(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const { W, H } = window.World;
  const { VIEW } = window.CatRender;
  const P = window.CatPose;
  const T = window.Things;
  const L = window.CatLooks;
  const Perf = window.CatPerformance;
  const Sound = window.Sound;
  const { hypot, min, max, exp, atan2, floor, random, abs } = Math;
  const clamp = P.clamp;
  const fin = (v, lo, hi, fallback = 0) => (Number.isFinite(Number(v)) ? clamp(Number(v), lo, hi) : fallback);
  const MAC = !!window.__MAC__;
  const DESK = !!window.__DESK__ || MAC;
  const BAR = DESK ? 0 : 48;
  const SCALE = 1.2;
  const HOME = { x: W - 150, y: H - 6 };
  const KEY = 'duo-cats.set';
  const BORN = ['mo', 'nuo'];
  const STATES = new Set(['busy', 'rest', 'away', 'dnd']);
  const MODES = new Set(['stay', 'work', 'away']);
  const WHERES = new Set(['follow', 'corner', 'fixed']);
  const Pointer = window.PointerKit;
  const Cursor = window.CursorKit || null;
  let cursorCtl = null;
  const MOVE_MODES = Pointer.MOVE_MODES;
  const ACTS_ALLOW = new Set(['swat', 'scroll', 'purr', 'dizzy', 'meow']);
  const TOUCH_ALLOW = new Set(['rub2', 'lift', 'drop', 'punch', 'pounce']);
  const ABLE = 2;
  let peerAble = 1;

  const set = { small: 0.4, other: 0.5, where: 'follow', spotX: HOME.x, spotY: HOME.y, lag: 0.07, mode: 'stay', move: 'follow', feedback: true, volumeMeow: false, cursor: 'system', cursorSize: 1, cursorStroke: 'auto', cursorColor: '#cf2b37', dnd: false, visit: true, name: '', look: '', mate: '', sound: 0.6, theirs: '', screens: true };
  const perfMode = value => ['eco', 'quality'].includes(value) ? value : 'balanced';
  set.performanceMode = 'balanced';
  set.avoidTyping = true;
  try {
    const q = JSON.parse(localStorage.getItem(KEY) || '{}');
    if (q && typeof q === 'object' && !Array.isArray(q)) {
      for (const n of Object.keys(set)) {
        if (!Object.hasOwn(q, n) || typeof q[n] !== typeof set[n]) continue;
        if (typeof set[n] === 'number') { if (Number.isFinite(q[n])) set[n] = q[n]; }
        else set[n] = q[n];
      }
    }
  } catch {}
  set.performanceMode = perfMode(set.performanceMode);
  set.small = fin(set.small, 0.25, 1, 0.4);
  set.other = fin(set.other, 0.25, 1, 0.5);
  set.lag = fin(set.lag, 0.03, 0.18, 0.07);
  set.sound = fin(set.sound, 0, 1, 0.6);
  set.spotX = fin(set.spotX, 0, W, HOME.x);
  set.spotY = fin(set.spotY, 0, H, HOME.y);
  set.name = String(set.name || '').trim().slice(0, 8);
  Pointer.normalizeSettings(set);
  if (Cursor) Cursor.normalizeSettings(set);
  if (!['stay', 'work'].includes(set.mode)) set.mode = 'stay';
  if (!WHERES.has(set.where)) set.where = 'follow';
  if (set.look && !L.has(set.look)) set.look = '';
  if (set.mate && !L.has(set.mate)) set.mate = '';
  if (set.theirs && !L.has(set.theirs)) set.theirs = '';
  const keep = () => { try { localStorage.setItem(KEY, JSON.stringify(set)); } catch {} };

  let k = 1;
  let ox = 0;
  let oy = 0;
  function fit() {
    k = min(innerWidth / W, (innerHeight - BAR) / H);
    ox = (innerWidth - W * k) / 2;
    oy = innerHeight - BAR - H * k;
    const d = devicePixelRatio || 1;
    for (const c of [$('over'), $('under')]) {
      c.width = innerWidth * d;
      c.height = innerHeight * d;
      c.style.width = innerWidth + 'px';
      c.style.height = innerHeight + 'px';
    }
  }
  const view = () => ({ l: -ox / k, r: (innerWidth - ox) / k, top: -oy / k });
  addEventListener('resize', () => { fit(); if (mouse.raw) hear(mouse.raw); net.send({ t: 'view', v: view() }); });
  fit();
  const toStage = (x, y) => ({ x: (x - ox) / k, y: (y - oy) / k });
  const toPage = (x, y) => [ox + x * k, oy + y * k];

  let cats;
  try {
    cats = BORN.map((name, i) => {
      const box = document.createElement('div');
      const body = document.createElement('canvas');
      const fx = document.createElement('canvas');
      box.append(body, fx);
      $('cats').append(box);
      return { name, look: L.of(name), box, body, fx: fx.getContext('2d'), draw: window.CatRender.create(body, name), motion: window.CatMotion.create(i ? HOME.x : 200, HOME.y, SCALE), size: 1, sizeV: 0, air: 0, holds: false, mouth: [0, 0], head: [0, -60], cover: null, state: null, slipAt: 0, round: [], rear: 30 };
    });
  } catch (e) {
    console.error(e);
    $('error').hidden = false;
    $('error').textContent = '这个浏览器没有开启 WebGL2，小猫画不出来。请换用新版 Chrome 或 Edge，并打开硬件加速。';
    return;
  }

  let me = 0;
  let host = true;
  let peer = false;
  let met = false;
  let linked = false;
  let ready = false;
  let peerState = 'busy';
  let myState = 'busy';
  let inbox = [];
  const you = () => 1 - me;
  const input = [{ x: 200, y: 400 }, { x: HOME.x, y: HOME.y }];
  let theirsAt = 0;
  let peerMode = 'stay';
  let peerGirth = 1;
  let keptAs = '';
  let lastInput = performance.now();
  let moved = false;
  let typing = false;
  let clock = 0;
  const pointer = {
    clicks: Pointer.createClickRouter(),
    middle: Pointer.createMiddleGate(),
    wheel: Pointer.createWheelMerger(),
    roam: Pointer.createRoamPlanner(),
    nearSide: 1,
    wasLed: false,
  };
  let freeTarget = null;
  const resetFree = () => { pointer.roam.reset(); freeTarget = null; };
  const setMove = (m) => {
    if (!MOVE_MODES.includes(m)) return;
    set.move = m;
    resetFree();
  };

  const world = window.World.create((ev) => { happen(ev); net.send({ t: 'ev', ev }); });
  let kicks = 0;
  const guessed = {};
  const late = () => clamp(trip.rtt / 2000, 0, 0.06);
  const guess = (ev) => { if (ev && ev.who === me && clock - (guessed[ev.e] || -9) > 0.12) { guessed[ev.e] = clock; happen(ev); } };
  const stale = (ev) => ev.who === me && ['hit', 'swat', 'trap', 'tap', 'steal'].includes(ev.e) && clock - (guessed[ev.e] === undefined ? -9 : guessed[ev.e]) < 0.7;
  const request = (slot, m) => {
    if (host) { world.request(slot, m, false); return; }
    if (slot !== me) return;
    if (m.t === 'kick') m.k = ++kicks;
    net.send({ t: 'req', m });
    if (m.t === 'kick' && world.ahead) world.ahead.kick(me, m, guess);
  };
  const ask = (m) => request(me, m);

  const sync = window.CatSync.create();
  const trip = { rtt: 0, their: 0, at: 0, p: 0, w: 0 };
  const stamp = () => ({ n: Math.round(performance.now() * 10) / 10, e: trip.their, h: trip.their ? Math.round((performance.now() - trip.at) * 10) / 10 : 0 });
  function timely(m) {
    if (!m || (m.t !== 'p' && m.t !== 'w')) return false;
    if (m.n === undefined) return true;
    const n = Number(m.n);
    if (!Number.isFinite(n) || n <= 0) return false;
    sync.heard(m, performance.now());
    if (n <= trip[m.t]) return false;
    trip[m.t] = n;
    if (n > trip.their) { trip.their = n; trip.at = performance.now(); }
    const e = Number(m.e) || 0;
    const h = Number(m.h) || 0;
    const r = performance.now() - e - h;
    if (e && Number.isFinite(r) && r >= 0 && r < 4000) trip.rtt = trip.rtt ? trip.rtt + (r - trip.rtt) * (r < trip.rtt ? 0.3 : 0.08) : r;
    return true;
  }
  const newTrip = () => { Object.assign(trip, { rtt: 0, their: 0, at: 0, p: 0, w: 0 }); far.on = false; sync.reset(); };
  const far = { on: false, x: 0, y: 0, vx: 0, vy: 0, at: 0 };
  let led = false;
  let nigh = false;
  let grown = false;
  let tick = 0;

  function foresee() {
    const w = world.state;
    const y = you();
    const q = input[y];
    const now = performance.now();
    const mine = cats[me].motion;
    const holds = w.ball && w.ball.hold >= 0;
    led = peer && sync.on && !cats[y].cover && !fetch && !match() && (set.where === 'follow' || inGame(y) && !!(w.rope || w.ball && (w.ball.hold === y || w.ball.joined[me])));
    if (led) pointer.wasLed = true;
    if (led) {
      const o = sync.ahead;
      const a = mine.body;
      const v = mine.vel;
      const dx = o.x - a.x;
      const dy = (o.y - a.y) * 1.4;
      const l = hypot(dx, dy) || 1;
      const way = ((v.x - o.vx) * dx + (v.y - o.vy) * 1.4 * dy) / l;
      const closing = way < 0 ? min(0, way + 600) : min(way, 700);
      nigh = l - closing * 0.55 < (nigh ? 340 : 260);
      grown = l - max(0, closing) * 0.2 < (grown ? 230 : 180);
    } else nigh = grown = false;
    sync.step(now - tick < 40 ? tick : now, led && nigh && !holds && !w.yarn && !(mine.laid && cats[y].motion.laid), mine.laid);
    if (!peer || !far.on) return;
    const p = w.rope && w.rope.tug ? far : sync.mouse;
    q.x = p.x;
    q.y = p.y;
  }

  let bot = window.Partner.create(1, (slot, m) => world.request(slot, m, false));
  const botOn = () => !met && host && ready;
  const present = () => peer || botOn();
  const away = () => !present() || peerState === 'away' || peerState === 'dnd';
  const reachable = () => botOn() || peer && peerState !== 'dnd';
  const inGame = (i) => {
    const w = world.state;
    return !!(w.rope && !w.rope.gone && w.rope.joined[i] || w.ball && !w.ball.gone && w.ball.joined[i] && !w.ball.mail || w.yarn && !w.yarn.gone && w.yarn.joined[i]);
  };
  const match = () => { const y = world.state.yarn; return !!(y && !y.gone); };
  let peerName = '';
  const ta = () => peerName || 'TA';
  let theirs = null;

  const A = window.CatAppearance;
  const lookStorage = {
    getItem(k) { try { return localStorage.getItem(k); } catch { return null; } },
    setItem(k, v) { localStorage.setItem(k, v); }, // createStore handles quota errors
  };
  const lookStore = A.createStore({ CatLooks: L, storage: lookStorage });
  try {
    if (!localStorage.getItem(A.STORAGE_KEY)) {
      if (A.isBreedId(set.look, L)) lookStore.set('me', set.look, false);
      if (A.isBreedId(set.mate, L)) lookStore.set('mate', set.mate, false);
      lookStore.commit();
    }
  } catch { /* storage unavailable */ }
  let peerLook = null;
  const lookRx = A.createLookReceiver({ CatLooks: L });
  let lookWho = 'me';
  // Non-null only while the hand-paint editor is open. It is the single switch that keeps
  // desktop hit-testing, native input forwarding and every cat-facing listener away from the
  // editor panel; see openPaintEditor() below.
  let paintSession = null;
  let paintLeaseTimer = null;

  function dress() {
    const otherLook = peer
      ? peerLook || A.normalizeAppearance(A.isBreedId(set.theirs, L) ? set.theirs : BORN[you()], L)
      : lookStore.get('mate');
    const specs = [
      { i: me, slot: 'custom-me', look: lookStore.get('me') },
      { i: you(), slot: peer ? 'custom-peer' : 'custom-mate', look: otherLook },
    ];
    const dots = ['', ''];
    for (const { i, slot, look } of specs) {
      const c = cats[i];
      const norm = A.installSlot(L, slot, look);
      const baseChanged = c.appearanceBase !== norm.base;
      c.name = slot;
      c.look = L.of(slot);
      c.appearanceBase = norm.base;
      // Apply the real breed before the first motion update, including remote and preset swaps.
      Object.assign(c.motion.tune, {
        breed: norm.base, dog: c.look.kind === 'dog', heavy: c.look.heavy || 0,
        stride: c.look.build.stride || 1, face: false,
      });
      c.draw.coat(slot);
      if (baseChanged && clock > 1) Sound.play('pop', { x: c.motion.body.x / W * 2 - 1 });
      dots[i] = c.look.dot;
    }
    T.COAT[me] = dots[me];
    T.COAT[you()] = dots[you()] === dots[me] ? '#7fb2e5' : dots[you()];
  }

  let rope = null;
  let ropeId = 0;
  let fetch = null;
  let shownBall = null;
  let lastSent = 0;
  let lastPointer = 0;
  let sentEmpty = 4;
  const puffs = T.puffs();
  const { Bubble } = window;
  const lead = Bubble.trail([10, 17]);

  function pickOf(el, kind, dx, dy, who, icon) {
    const c = el.querySelector('canvas');
    const d = max(2, devicePixelRatio || 1);
    c.width = c.height = 76 * d;
    el.hidden = true;
    return { kind, el, g: c.getContext('2d'), d, hot: 0, dx, dy, icon, b: Bubble.create({ w: 90, h: 86, heavy: 3.5, el, float: 0.8, from: () => crown(who()) }) };
  }
  const OWN = [['rope', '红线'], ['paper', '纸团'], ['blanket', '毯子'], ['yarn', '足球'], ['set', '设置']];
  const button = (box, kind, name) => {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'float pick';
    el.dataset.kind = kind;
    el.setAttribute('role', 'menuitem');
    const c = document.createElement('canvas');
    const s = document.createElement('span');
    s.textContent = name;
    el.append(c, s);
    box.append(el);
    return el;
  };
  const picks = {
    own: OWN.map(([kind, name], i) => pickOf(button($('menu'), kind, name), kind, (i - 2) * 98, [-84, -132, -150, -132, -84][i], () => me, (g, t, hot) => T.icon(g, kind, t, hot))),
  };
  const strip = Bubble.create({ el: $('where'), fit: $('where'), heavy: 3.4, float: 0.5, box: true, from: () => crown(you()) });
  const sheetOfPaper = Bubble.create({ el: $('write'), fit: $('write'), heavy: 3.8, float: 0.7, from: () => crown(me) });
  const nowStrip = Bubble.create({ el: $('now'), fit: $('now'), heavy: 3, float: 0.5, box: true, from: () => crown(me) });
  const panel = Bubble.create({ el: $('settings'), fit: $('settings'), heavy: 3.8, float: 0.25, box: true, from: () => crown(me) });
  const talk = {};
  for (const id of ['say', 'mine']) talk[id] = { dots: Bubble.trail([7, 12]), b: Bubble.create({ el: $(id), fit: $(id), heavy: 3.5, from: () => crown(speech.has($(id)) ? speech.get($(id)).slot : me) }) };
  const wish = { open: '', at: [0, 0], who: 0, flip: 1, set: 'own' };

  const sanitizeInboxItem = (raw) => {
    if (!raw || typeof raw !== 'object') return null;
    const kind = raw.kind === 'paper' ? 'paper' : (raw.kind === 'blanket' || raw.kind === 'cloth' ? 'blanket' : '');
    if (!kind) return null;
    return { kind, text: kind === 'paper' ? String(raw.text || '').trim().slice(0, 80) : '', at: fin(raw.at, 0, Date.now() + 60000, Date.now()) };
  };

  const onNet = (m) => {
    if (!m || typeof m !== 'object' || typeof m.t !== 'string') return;
    if (m.t === 'hello') {
      if (m.resetPeer) {
        inbox = [];
        world.state = { rope: null, ball: null, yarn: null, score: [0, 0] };
        shownBall = null;
        fetch = null;
        rope = null;
        ropeId = 0;
        $('text').value = '';
        if (wish.open === 'write') closeMenu();
        if (!$('letter').hidden) {
          $('letter').hidden = true;
          $('letter').querySelector('p').textContent = '';
          $('letter').querySelector('footer').textContent = '';
        }
        peerLook = null;
        lookRx.reset();
        peerName = '';
        set.theirs = '';
        theirs = null;
        keep();
      }
      if (!m.met) peerName = '';
      newTrip();
      keptAs = '';
      peerMode = 'stay';
      peerGirth = 1;
      nuzzleEnd();
      letUp();
      peerAble = 1;
      giveUp();
      pushes[0] = pushes[1] = 0;
      cloths.forEach((o) => { if (o.on >= 0) uncover(o.on); });
      const mineAt = { ...input[me] };
      me = m.slot === 1 ? 1 : 0;
      host = m.host === me;
      peer = !!m.peer;
      met = !!m.met;
      linked = ready = true;
      bot = window.Partner.create(you(), (slot, q) => world.request(slot, q, false));
      peerState = peer ? 'busy' : met ? 'away' : 'busy';
      if (peer) world.state = { rope: null, ball: null, yarn: null, score: [0, 0] };
      if (!met && set.theirs) { set.theirs = ''; keep(); }
      if (!peer) { peerLook = null; lookRx.reset(); }
      dress();
      if (Array.isArray(m.mail)) {
        for (const item of m.mail) {
          const clean = sanitizeInboxItem(item);
          if (clean && inbox.length < 8) inbox.push(clean);
        }
      }
      input[you()] = { x: HOME.x, y: HOME.y };
      cats[you()].motion.jump(HOME.x, HOME.y);
      if (!moved) { input[me] = { x: W * 0.42, y: H - 60 }; cats[me].motion.jump(input[me].x, input[me].y); }
      else input[me] = mineAt;
      back.on = false;
      back.still = 0;
      cats.forEach((c) => { c.motion.waiting = false; });
      sentAt.x = NaN;
      net.send({ t: 'view', v: view() });
      net.send({ t: 'name', n: set.name });
      tellState();
      lookSync.reset();
      sendMyLook(true);
      if (peer) say($('say'), you(), `和${ta()}连上了`, 3);
      showPair();
      syncLookEditor();
    } else if (m.t === 'join') {
      peerLook = null;
      lookRx.reset();
      peer = met = true;
      host = m.host === me;
      peerState = 'busy';
      newTrip();
      keptAs = '';
      peerMode = 'stay';
      peerGirth = 1;
      peerAble = 1;
      giveUp();
      const b = world.state.ball;
      if (b && b.mail) world.state.ball = null;
      world.drop();
      uncover(you());
      net.send({ t: 'view', v: view() });
      net.send({ t: 'name', n: set.name });
      tellState();
      sendMyLook(true);
      dress();
      syncLookEditor();
      net.send({ t: 'w', s: world.pack(), ...stamp() });
      sentAt.x = NaN;
      say($('say'), you(), `${ta()}来了`, 3);
      showPair();
    } else if (m.t === 'leave') {
      peer = false; host = true; peerState = 'away'; theirs = null; keptAs = ''; peerAble = 1; giveUp();
      world.drop();
      peerLook = null;
      lookRx.reset();
      lookSync.cancel();
      dress();
      syncLookEditor();
    } else if (m.t === 'stranger') {
      const sid = String(m.id || '').slice(0, 128);
      if (sid && sid !== shut) { knocks = sid; if (wish.open !== 'set') openSettings('pair'); else showPair(); }
    } else if (m.t === 'lost') {
      peer = false; linked = false; host = true; ready = ready || !m.far; peerAble = 1; giveUp();
      world.drop();
      peerLook = null;
      lookRx.reset();
      lookSync.cancel();
      dress();
      syncLookEditor();
    } else if (['full', 'nocode', 'slow'].includes(m.t)) {
      const why = { full: '这个码已经有两个人在用了', nocode: '没找到这个码，看看对方是不是开着', slow: '试得太多了，过一分钟再试' }[m.t];
      if (m.far) { showPair(why); if (wish.open !== 'set') openSettings('pair', why); }
      else fail('这个房间已经有两个人了，请让对方换一个配对码。');
    } else if (m.t === 'info') {
      if (wish.open === 'set') showPair();
    } else if (m.t === 'name') {
      peerName = String(m.n || '').trim().slice(0, 8);
    } else if (m.t === 'file') {
      fail('请先运行 node server.mjs，再从它给出的地址打开。');
      ready = true;
    } else if (m.t === 'state') {
      peerState = STATES.has(m.s) ? m.s : 'busy';
      peerMode = MODES.has(m.m) ? m.m : 'stay';
      peerGirth = m.z ? fin(m.z, 0.25, 1, 1) : 1;
      peerAble = m.v ? fin(m.v, 1, 99, 1) : 1;
      keptNow(WHERES.has(m.w) ? m.w : 'follow');
    } else if (m.t === 'p') {
      if (!timely(m)) return;
      const first = !far.on;
      const was = theirsAt;
      const px = fin(m.x, -200, W + 200, far.x);
      const py = fin(m.y, -400, H + 200, far.y);
      const same = far.x === px && far.y === py && !(Array.isArray(m.b) && (m.b[2] || m.b[3]));
      Object.assign(far, { on: true, x: px, y: py, vx: fin(m.vx, -3500, 3500, 0), vy: fin(m.vy, -3500, 3500, 0), at: performance.now() });
      if (first) { input[you()].x = far.x; input[you()].y = far.y; }
      theirsAt = performance.now();
      if (same) theirsAt = was;
    } else if (m.t === 'req' && host) {
      world.request(you(), m.m, true);
    } else if (m.t === 'w' && !host) {
      if (timely(m)) { world.applyRemote(m.s); world.ahead.heard((Number(m.e) > 0 ? Number(m.e) + (Number(m.h) || 0) + late() * 750 : performance.now()) / 1000); }
    } else if (m.t === 'ev' && !host) {
      const ev = sanitizeEvent(m.ev);
      if (ev && !stale(ev)) happen(ev);
    } else if (m.t === 'blanket' || m.t === 'later') {
      const item = sanitizeInboxItem(m.t === 'blanket' ? { kind: 'blanket', at: m.at } : m);
      if (!item || inbox.length >= 8) return false;
      inbox.push(item);
      return true;
    } else if (m.t === 'bare') {
      uncover(me);
    } else if (m.t === 'view' && m.v && typeof m.v === 'object') {
      const l = fin(m.v.l, -2000, W, 0);
      const r = fin(m.v.r, 0, W + 2000, W);
      const top = fin(m.v.top, -1000, H, 0);
      if (r - l >= 320 && top < H - 120) theirs = { l, r, top };
    } else if (m.t === 'look' || m.t === 'coatPaint' || m.t === 'coatPaintChunk') {
      const parsed = lookRx.accept(m, peerLook);
      if (parsed) {
        peerLook = parsed.look;
        set.theirs = parsed.base;
        dress();
        syncLookEditor();
      }
    } else if (m.t === 'act') {
      if (m.name === 'push') pushes[you()] = m.arg && m.arg.on === 1 ? clock + 5 : 0;
      else if (m.name === 'aim' || m.name === 'strike') prowling(you(), m.name, m.arg);
      else if (ACTS_ALLOW.has(m.name)) {
        const arg = m.name === 'swat' ? (m.arg === -1 || m.arg === 0 || m.arg === 1 ? m.arg : 1) : m.name === 'scroll' ? fin(m.arg, -300, 300, 0) : undefined;
        playAct(you(), m.name, arg, !inGame(you()) && m.name !== 'meow');
      }
    } else if (m.t === 'touch') {
      if (TOUCH_ALLOW.has(m.how)) touched(m.how, fin(m.p, 0, 1, 0));
    } else if (m.t === 'thanks') {
      uncover(you());
      cats[you()].motion.start('purr');
    }
    status();
  };
  const net = window.Net.connect(onNet);

  function sendMyLook(immediate) {
    const look = lookStore.get('me');
    return immediate ? lookSync.sendNow(look, true) : lookSync.push(look);
  }
  const lookSync = A.createLookSync({ CatLooks: L, send: (m) => net.send(m), delay: 150 });

  function applyLocalLook(who, raw, opts = {}) {
    const side = who === 'mate' ? 'mate' : 'me';
    const save = opts.persistNow !== false;
    const result = opts.requireSave ? lookStore.trySet(side, raw, true) : null;
    if (result && !result.ok) return false;
    const norm = result ? result.value : lookStore.set(side, raw, save);
    set[side === 'me' ? 'look' : 'mate'] = norm.base;
    if (save) keep();
    dress();
    syncLookEditor();
    if (save) showLooks();
    if (side === 'me') {
      if (opts.immediate) lookSync.sendNow(norm, false);
      else lookSync.push(norm);
    }
    return norm;
  }

  function sanitizeEvent(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.e !== 'string') return null;
    const who = raw.who === 0 || raw.who === 1 ? raw.who : -1;
    const by = raw.by === 0 || raw.by === 1 ? raw.by : -1;
    switch (raw.e) {
      case 'crumple': return { e: 'crumple', x: fin(raw.x, -200, W + 200, W / 2), v: fin(raw.v, 0, 5000, 0) };
      case 'taut': return { e: 'taut' };
      case 'drop': return (raw.kind === 'rope' || raw.kind === 'paper' || raw.kind === 'yarn') && by >= 0 ? { e: 'drop', kind: raw.kind, by } : null;
      case 'plop': return who >= 0 ? { e: 'plop', who, power: fin(raw.power, 0, 1, 0.5) } : null;
      case 'heave': return who >= 0 ? { e: 'heave', who, power: fin(raw.power, 0, 1, 0.5), held: !!raw.held } : null;
      case 'win': return who >= 0 ? { e: 'win', who, x: fin(raw.x, 40, W - 40, W / 2), y: fin(raw.y, 100, H - 10, H - 20) } : null;
      case 'fling': return { e: 'fling', vx: fin(raw.vx, -2600, 2600, 0), vy: fin(raw.vy, -2400, 2400, 0) };
      case 'sink': return { e: 'sink', kind: 'rope' };
      case 'swat': return who >= 0 ? { e: 'swat', who, side: raw.side === -1 ? -1 : 1 } : null;
      case 'opened': return who >= 0 ? { e: 'opened', who } : null;
      case 'leave': return raw.kind === 'rope' || raw.kind === 'paper' || raw.kind === 'yarn' ? { e: 'leave', kind: raw.kind } : null;
      case 'out': return raw.kind === 'rope' || raw.kind === 'paper' || raw.kind === 'yarn' ? { e: 'out', kind: raw.kind } : null;
      case 'hit': return who >= 0 ? { e: 'hit', who, x: fin(raw.x, -200, W + 200, W / 2), y: fin(raw.y, 0, H, H / 2), power: fin(raw.power, 0, 1, 0.5) } : null;
      case 'steal': return who >= 0 ? { e: 'steal', who, x: fin(raw.x, -200, W + 200, W / 2), y: fin(raw.y, 0, H, H / 2) } : null;
      case 'trap': return who >= 0 ? { e: 'trap', who } : null;
      case 'tap': return who >= 0 ? { e: 'tap', who, x: fin(raw.x, -200, W + 200, W / 2), y: fin(raw.y, 0, H, H / 2) } : null;
      case 'thud': return { e: 'thud', x: fin(raw.x, -200, W + 200, W / 2), y: fin(raw.y, 0, H, H / 2), wall: raw.wall ? 1 : 0 };
      case 'post': return { e: 'post', x: fin(raw.x, -200, W + 200, W / 2), y: fin(raw.y, 0, H, H / 2) };
      case 'goal': return raw.side === 0 || raw.side === 1 ? { e: 'goal', side: raw.side, who: 1 - raw.side, end: !!raw.end } : null;
      default: return null;
    }
  }

  function fail(text) {
    $('error').hidden = false;
    $('error').textContent = text;
  }

  const THROAT = new Set(['meow', 'mew', 'trill', 'growl', 'screech', 'yawn', 'sneeze', 'bark', 'whine']);
  const CRY = { meow: 'bark', mew: 'whine', trill: 'whine', growl: 'bark', screech: 'bark' };
  const isDog = (i) => cats[i].look.kind === 'dog';
  const pan = (x) => x / W * 2 - 1;
  function noise(slot, name, o = {}) {
    const c = cats[slot];
    const n = isDog(slot) && CRY[name] || name;
    Sound.play(n, { ...o, rate: (o.rate || 1) * (n === 'bark' ? Math.sqrt(c.look.voice) : THROAT.has(n) ? c.look.voice : 1), gain: (o.gain || 1) * (0.5 + 0.5 * min(1, c.size)), x: pan(c.motion.body.x) });
  }
  const ACTS = {
    yawn: [[0.2, 'yawn']],
    sneeze: [[0.12, 'sniff', { gain: 0.5 }], [0.45, 'sniff', { gain: 0.8 }], [0.83, 'sneeze']],
    wash: [[0.3, 'lick'], [0.72, 'lick'], [1.95, 'lick'], [2.37, 'lick']],
    scratch: [[0.25, 'scratch']],
    shake: [[0.08, 'flutter'], [0.42, 'flutter', { rate: 1.1 }]],
    wake: [[0.25, 'yawn', { gain: 0.6, rate: 1.15 }]],
    stretch: [[0.35, 'trill', { gain: 0.8 }]],
    purr: [[0.08, 'trill']],
    nuzzle: [[0.15, 'trill', { gain: 0.7 }]],
    dizzy: [[0, 'dizzy'], [0.75, 'dizzy', { rate: 0.85 }], [1.72, 'thud'], [2.1, 'mew', { gain: 0.7 }]],
    plop: [[0, 'whoosh', { gain: 0.7 }], [0.2, 'thud'], [0.33, 'mew']],
    fly: [[0.02, 'whoosh'], [0.12, 'screech'], [0.9, 'thud'], [1.2, 'pat'], [2.78, 'flutter']],
  };
  function listen(c, i, dt) {
    const s = c.state;
    const q = c.ear || (c.ear = { act: '', at: 0, n: 0, step: 0, nap: 0 });
    const big = 0.45 + 0.55 * min(1, c.size);
    const at = { rate: c.look.voice, x: pan(s.x) };
    if (s.act !== q.act) { q.act = s.act; q.at = clock; q.n = 0; }
    const list = ACTS[s.act];
    if (list) while (q.n < list.length && clock - q.at >= list[q.n][0]) { const [, name, o] = list[q.n++]; noise(i, name, o); }
    Sound.loop('purr' + i, 'purring', isDog(i) ? 0 : max(s.fx.purr || 0, s.act === 'nuzzle' ? 0.8 : 0) * big, at);
    q.nap = s.sleep > 0.7 ? q.nap + dt : 0;
    Sound.loop('nap' + i, isDog(i) || c.look.heavy ? 'snoring' : 'napping', q.nap ? clamp(1 - (q.nap - 16) / 6, 0, 1) * big * 0.8 : 0, at);
    if (c.size > 0.8 && s.air < 1 && c.pace > 420 && !c.pull) {
      q.step += dt * min(13, 6 + c.pace / 160);
      if (q.step > 1) { q.step = 0; noise(i, 'tap', { gain: 0.6 }); }
    }
  }

  function happen(ev) {
    const c = (i) => cats[i].motion;
    const floorDir = (i) => {
      const a = cats[i].motion.body;
      const b = cats[1 - i].motion.body;
      const d = hypot(b.x - a.x, b.y - a.y) || 1;
      return [(b.x - a.x) / d, (b.y - a.y) / d];
    };
    if (ev.e === 'crumple') Sound.play('paper', { x: pan(ev.x), gain: min(1, ev.v / 800), rate: 1.2 });
    else if (ev.e === 'taut') Sound.play('twang', { gain: 0.8 });
    else if (ev.e === 'drop') {
      fetch = null;
      bot.wake();
      Sound.play('whoosh', { gain: 0.6, rate: 0.8 });
      if (ev.by === you()) say($('say'), you(), '', 3.2, ev.kind);
      if (ev.kind === 'yarn' && !did.ball) { did.ball = true; say($('mine'), me, '走过去就能推着跑，左键射门，碰到球就能断', 5); }
    } else if (ev.e === 'plop') {
      for (const i of [0, 1]) {
        const [x, y] = floorDir(i);
        const v = -(260 + 360 * ev.power) * (i === ev.who ? 0.7 : 1);
        c(i).start('plop', { vx: x * v, vz: y * v });
        dust(i, 9);
      }
      if (rope) rope.fling(0, -420 * ev.power);
      letGo(true);
    } else if (ev.e === 'heave') {
      const b = c(1 - ev.who).body;
      c(ev.who).heave();
      twang = 1;
      if (!ev.held) c(1 - ev.who).trip(ev.power);
      noise(ev.who, 'growl', { gain: 0.6, rate: 1.15 });
      noise(ev.who, 'whoosh', { gain: 0.8 });
      Sound.play('twang', { gain: 0.35 + 0.4 * ev.power, rate: 1.3 });
      if (ev.held) strokes(b.x, b.y - 50, 7); else dust(1 - ev.who, 3 + 3 * ev.power);
      dust(ev.who, 3);
      did.heave = did.heave || ev.who === me;
    } else if (ev.e === 'win') {
      const l = 1 - ev.who;
      const [x, y] = floorDir(l);
      const side = ev.x >= c(l).body.x ? 1 : -1;
      c(l).start('fly', { x1: ev.x, y1: ev.y, apex: 215, yaw: side * 1.3 });
      c(ev.who).start('plop', { vx: -x * 300, vz: -y * 300 });
      if (rope) rope.fling(side * 620, -760);
      dust(l, 6);
      strokes(c(l).body.x, c(l).body.y - 45, 9);
      setTimeout(() => { dust(l, 9); strokes(ev.x, ev.y - 8, 10); }, 930);
      setTimeout(() => dust(l, 8), 1260);
      setTimeout(() => { if (!cats[ev.who].motion.act) cats[ev.who].motion.start('purr'); }, 1900);
      Sound.play('win', { gain: ev.who === me ? 1 : 0.5, after: 0.95 });
      letGo(true);
    } else if (ev.e === 'fling') {
      if (rope) rope.toss(ev.vx, ev.vy);
    } else if (ev.e === 'sink') {
      if (rope) rope.sink();
      letGo(true);
    } else if (ev.e === 'steal') {
      noise(ev.who, 'pat');
      strokes(ev.x, ev.y - 6, 6, 0.4);
      if (clock > stealAt) { stealAt = clock + 1.4; say(ev.who === me ? $('mine') : $('say'), ev.who, ['断！', '拿来！', '我的球'][floor(random() * 3)], 0.8); }
    } else if (ev.e === 'trap') noise(ev.who, 'pat', { gain: 0.5 });
    else if (ev.e === 'tap') noise(ev.who, 'tap', { gain: 0.7, rate: 0.8 });
    else if (ev.e === 'thud') Sound.play(ev.wall ? 'thud' : 'land', { x: pan(ev.x), gain: 0.3, rate: 1.3 });
    else if (ev.e === 'post') { Sound.play('tap', { x: pan(ev.x), gain: 0.8, rate: 0.55 }); strokes(ev.x, ev.y, 5, 0.4); }
    else if (ev.e === 'hit') {
      Sound.play('pat', { x: pan(ev.x), gain: 0.5 + 0.5 * ev.power, rate: 0.85 });
      if (ev.power > 0.35) strokes(ev.x, ev.y, 5 + Math.round(4 * ev.power), 0.5);
    } else if (ev.e === 'goal') {
      T.net[ev.side] = 1;
      pop[1 - ev.side] = 1;
      const f = world.field;
      const gx = ev.side ? f.r - 60 : f.l + 60;
      const gy = (f.top + H) / 2;
      for (let j = 0; j < (ev.end ? 5 : 2); j++) puffs.heart(gx, gy - 40, gx + (random() - 0.5) * 160, gy - 120 - random() * 60, 1.1 + random() * 0.5, 2);
      strokes(gx, gy - 30, 12, 0.8);
      Sound.play(ev.end ? 'win' : 'tap', { x: pan(gx) * 0.5, rate: ev.end ? 1 : 1.35 });
      c(ev.who).start(ev.end ? 'purr' : 'meow');
      noise(ev.who, 'meow', { gain: 0.8 });
      c(1 - ev.who).start('plop');
      say(ev.who === me ? $('mine') : $('say'), ev.who, ev.end ? '赢啦！' : '进！', 1.6);
      letGo(true);
    } else if (ev.e === 'swat') {
      c(ev.who).swat(ev.side);
    } else if (ev.e === 'opened') {
      Sound.play('paper');
      if (ev.who === you()) { c(you()).start('purr'); say($('say'), you(), '看到啦', 2.6); }
    } else if (ev.e === 'leave') {
      const at = ev.kind === 'rope' ? rope && rope.end(1) : shownBall;
      if (at && !$('letter').hidden) closeLetter();
      if (at) fetch = { kind: ev.kind, x: at.x, y: at.y, t: 0, got: false, rope, k: 1 };
    }
  }

  const strokes = (x, y, n, farDist = 1) => {
    for (let j = 0; j < n; j++) {
      const a = j / n * 2 * Math.PI + random() * 0.4;
      puffs.add('hit', x + Math.cos(a) * 58 * farDist, y + Math.sin(a) * 50 * farDist, Math.cos(a) * 210, Math.sin(a) * 210);
    }
  };
  const did = { shake: false, heave: false, ball: false };
  const pop = [0, 0];
  let stealAt = 0;
  let joinAt = 0;
  let goalShow = 0;
  let shownYarn = null;
  let twang = 0;
  let gauge = 0;
  let knot = [0, 0];
  let lastTug = null;
  function dust(i, n) {
    const b = cats[i].motion.body;
    for (let j = 0; j < n; j++) puffs.add('dust', b.x + (random() - 0.5) * 80, b.y - 2 + random() * 8, (random() - 0.5) * 260, -random() * 90);
  }

  const cloths = [];
  function cover(i, at) {
    const c = cats[i];
    if (c.cover) return;
    const b = c.motion.body;
    c.cover = { sim: T.cloth(b.x + c.rear, view().top), on: i, at: at || Date.now(), t: 0, free: 0, start: { ...input[me] } };
    cloths.push(c.cover);
  }
  function uncover(i, how = 'shake') {
    const c = cats[i];
    const o = c.cover;
    if (!o) return;
    c.cover = null;
    o.on = -1;
    noise(i, 'cloth', { rate: 1.3, gain: 0.8 });
    c.motion.press(false);
    if (how === 'shake') o.sim.toss(Math.sign(c.rear) * 170, -330);
  }
  function drape(dt, g) {
    for (let q = cloths.length - 1; q >= 0; q--) {
      const o = cloths[q];
      const c = o.on < 0 ? null : cats[o.on];
      const v = view();
      if (hold && hold.o === o && hold.moved > 8) o.sim.hold(hold.node, input[me].x, input[me].y);
      if (c && hold && hold.o === o && hold.moved > 8) { if (o.on !== me && peer) net.send({ t: 'bare' }); uncover(o.on, 'pull'); }
      if (!c && !o.sim.held) { o.free += dt; if (o.free > 3.2 && !o.sim.sunk) o.sim.sink(); }
      const under = o.on < 0 ? null : cats[o.on];
      o.sim.update(dt, under ? { round: c.round, floor: c.motion.body.y + 4, aim: c.motion.body.x + c.rear } : { round: [], floor: H - 8 });
      if (c && (o.t || o.sim.landed || o.sim.age > 3.5)) {
        if (!o.t) { c.motion.press(true); dust(o.on, 4); noise(o.on, 'cloth'); o.start = { ...input[me] }; }
        o.t += dt;
        if (o.on === me && o.t > 1.3 && hypot(input[me].x - o.start.x, input[me].y - o.start.y) > 40) {
          say($('mine'), me, `${ta()}给你盖了毯子，${ago(o.at)}`, 4.5);
          if (peer) net.send({ t: 'thanks' });
          uncover(me);
          setTimeout(() => { if (!cats[me].cover) cats[me].motion.start('stretch'); }, 700);
        }
      }
      if (o.sim.out(v.l, v.r)) {
        if (o.on >= 0) { cats[o.on].cover = null; cats[o.on].motion.press(false); }
        cloths.splice(q, 1);
        continue;
      }
      o.sim.draw(g);
    }
  }
  const ago = (at) => {
    const m = floor((Date.now() - at) / 60000);
    return m < 1 ? '刚刚' : m < 60 ? m + ' 分钟前' : m < 1440 ? floor(m / 60) + ' 小时前' : floor(m / 1440) + ' 天前';
  };

  const speech = new Map();
  function say(el, slot, text, seconds, kind) {
    el.classList.toggle('mail', false);
    talk[el.id].b.box = !!text && text.length > 10;
    if (kind) {
      const c = document.createElement('canvas');
      const g = c.getContext('2d');
      c.width = c.height = 104;
      g.setTransform(1.9, 0, 0, 1.9, 52, 52);
      T.icon(g, kind, 0, 0);
      el.replaceChildren(c);
    } else el.textContent = text;
    speech.set(el, { slot, until: clock + seconds, at: clock });
    talk[el.id].dots.show();
    talk[el.id].b.show(110);
  }
  const hush = (el, how) => {
    if (!speech.delete(el)) return;
    talk[el.id].b.hide(how);
    talk[el.id].dots.hide();
  };
  const crown = (slot) => {
    const c = cats[slot];
    const b = c.motion.body;
    return toPage(b.x + c.head[0], b.y + c.head[1] - c.air - 34 * SCALE * c.size);
  };

  function playAct(slot, name, arg, quietly) {
    const m = cats[slot].motion;
    if (name === 'swat') m.swat(arg);
    else if (name === 'scroll') m.scroll(arg);
    else if (['purr', 'dizzy', 'meow'].includes(name) && !nuzzleOn) m.start(name);
    if (name === 'meow') { say(slot === me ? $('mine') : $('say'), slot, isDog(slot) ? '汪！' : '喵！', 1.1); noise(slot, 'meow'); }
    if (quietly) return;
    if (name === 'swat') {
      const g = cats[slot].size > 0.8 ? 1 : 0.55;
      noise(slot, 'whoosh', { rate: 1.6, gain: 0.4 * g });
      setTimeout(() => noise(slot, 'pat', { gain: g }), arg ? 170 : 240);
    }
    if (name === 'scroll') noise(slot, arg < 0 ? 'tap' : 'rustle', { every: 0.13, gain: 0.8 });
  }
  let actAt = 0;
  function doAct(name, arg) {
    playAct(me, name, arg);
    if (peer && myState !== 'dnd' && (name === 'meow' || inGame(me) || clock > actAt)) { actAt = clock + 0.35; net.send({ t: 'act', name, arg }); }
  }
  function touched(how, p = 0) {
    const m = cats[me].motion;
    const o = cats[you()];
    if (how === 'pounce') pounced(me, clamp(fin(p, 0, 1, 0.6), 0, 1));
    else if (how === 'rub2') { if (rubbed < clock) say($('say'), you(), '摸摸', 1.8); rubbed = clock + 1.5; }
    else if (how === 'lift' && !dangle && !nuzzleOn && !cats[me].cover) { say($('say'), you(), '拎起来！', 1.6); liftUp(me, m.body.y, false); }
    else if (how === 'drop' && dangle && dangle.slot === me) letDrop(0, 0);
    else if (how === 'punch') { m.bump(90, 0, 0.7); strokes(m.body.x, m.body.y - 40 * cats[me].size, 7); noise(me, 'clap'); o.motion.swat(1); }
  }

  let nuzzleOn = 0;
  function nuzzleStart() {
    const a = cats[me].motion.body;
    const b = cats[you()].motion.body;
    const way = a.x <= b.x ? 1 : -1;
    nuzzleOn = clock + 2.6;
    cats[me].motion.start('nuzzle', { yaw: way * 1.05, lead: true, tx: b.x - way * 49, ty: b.y });
    cats[you()].motion.start('nuzzle', { yaw: -way * 1.05, lead: false, tx: b.x + way * 49, ty: b.y });
    const mx = (a.x + b.x) / 2;
    const my = min(a.y, b.y) - 76 * min(cats[me].size, cats[you()].size);
    for (let i = 0; i < 3; i++) puffs.heart(mx + (i - 1) * 18, my, mx + (i - 1) * 28, my - 42 - i * 10, 1.3 + i * 0.2, 1.7);
    noise(me, 'trill', { gain: 0.7 });
  }
  function nuzzleEnd() {
    if (!nuzzleOn) return;
    nuzzleOn = 0;
    cats.forEach((c) => { if (c.motion.act === 'nuzzle') c.motion.stop(); });
  }

  let hand = null;
  let dangle = null;
  let rubbed = 0;
  let liftT = 0;
  function liftUp(slot, ground, mine) {
    const b = cats[slot].motion.body;
    noise(slot, 'jump');
    noise(slot, 'mew');
    dangle = { slot, carry: { x: b.x, y: ground, air: 0, swing: 0 }, sv: 0, vx: 0, t: 0, mine };
    liftT = 0;
  }
  function letDrop(vx, vy) {
    if (!dangle) return;
    const v = view();
    const { slot, carry } = dangle;
    if (dangle.mine && set.where === 'fixed' && hypot(vx, vy) < 420) {
      carry.y = clamp(carry.y - carry.air + 14, v.top + 90, H - 6);
      carry.air = 14;
      const s = cats[slot].motion.tune.scale;
      set.spotX = Math.round(clamp(carry.x + 26 * s, v.l + 40, v.r - 40));
      set.spotY = Math.round(clamp(carry.y + 12 * s, v.top + 90, H - 6));
      keep();
    }
    const q = { x1: clamp(carry.x + vx * 0.25, max(0, v.l) + 50, min(W, v.r) - 50), y1: min(H - 6, carry.y), apex: max(18, carry.air + 12), yaw: 0.9 };
    dangle = null;
    cats[slot].motion.stop();
    cats[slot].motion.start('fly', q);
    setTimeout(() => { noise(slot, 'land'); dust(slot, 4); }, 350);
  }
  function stepHand(dt) {
    const o = cats[you()];
    if (hand && hand.mode === 'rub') {
      o.motion.stroke = clamp((input[me].x - o.motion.body.x) / 46, -1, 1);
      if (peer && clock > hand.told) { hand.told = clock + 1.1; net.send({ t: 'touch', how: 'rub2' }); }
      if (hypot(input[me].x - o.motion.body.x, input[me].y - o.motion.body.y + 60) > 125) endHand();
    } else if (hand) o.motion.stroke = null;
    cats[me].motion.stroke = rubbed > clock ? 0.7 * Math.sin(clock * 5) : null;
    if (!hand || hand.mode !== 'rub') o.motion.stroke = null;
    if (!dangle) return;
    const c = dangle.carry;
    const was = c.x;
    dangle.t += dt;
    liftT += dt;
    if (dangle.mine) {
      const e = 1 - exp(-dt / 0.045);
      c.y = min(H - 6, max(c.y, input[me].y + 108));
      c.x += (input[me].x - c.x) * e;
      c.air += (max(0, c.y - input[me].y - 108) - c.air) * e;
    } else {
      c.air += (86 - c.air) * (1 - exp(-dt / 0.2));
      if (dangle.t > 7) { letDrop(0, 0); return; }
    }
    dangle.vx += ((c.x - was) / dt - dangle.vx) * (1 - exp(-dt / 0.05));
    dangle.sv += ((clamp(-dangle.vx / 900, -1, 1) + (dangle.mine ? 0 : 0.22 * Math.sin(clock * 3)) - c.swing) * 70 - dangle.sv * 5) * dt;
    c.swing += dangle.sv * dt;
    cats[dangle.slot].motion.jump(c.x, c.y - c.air * 0.8);
  }
  function endHand() {
    if (!hand) return;
    const h = hand;
    hand = null;
    document.body.classList.remove('holding');
    cats[you()].motion.stroke = null;
    if (h.mode === 'lift') {
      const v = swing();
      letDrop(clamp(v.vx, -1700, 1700) * 0.7, clamp(v.vy, -1500, 1500) * 0.6);
      if (peer && set.where !== 'fixed') net.send({ t: 'touch', how: 'drop' });
    } else if (!h.mode) {
      if (set.feedback) doAct('swat', 1);
    }
  }

  let aim = null;
  let landing = null;
  let theirAim = 0;
  let lastFlyAt = -9;
  const tellAct = (name, arg) => { if (peer && myState !== 'dnd') net.send({ t: 'act', name, arg }); };
  function quarry(slot) {
    const p = input[slot];
    const b = cats[slot].motion.body;
    const o = cats[1 - slot];
    const q = o.motion.body;
    const near = hypot(q.x - b.x, (q.y - b.y) * 1.4) < 260;
    const cat = present() && near && !o.cover && (hypot(p.x - q.x, p.y - q.y + 30) < 150 || hypot(p.x - b.x, p.y - b.y) < 100);
    return cat ? { x: q.x, y: q.y, far: 128, low: H - 2, cat } : { x: p.x, y: p.y, low: H - 2, cat };
  }
  function lieInWait() {
    if (!set.feedback || typing || nuzzleOn > clock) return false;
    const w = world.state;
    const c = cats[me];
    if (paintSession || set.mode === 'work' || aim || hand || dangle || hold || press || gone || wish.open || c.cover || c.holds || w.rope && (w.rope.tug || w.rope.hold[me] >= 0) || /fly|dizzy|plop|nuzzle|leap/.test(c.motion.act || '')) return false;
    aim = { t: 0, told: 0, here: false };
    c.motion.aim(quarry(me));
    tellAct('aim', 1);
    return true;
  }
  function giveUp() {
    if (!aim) return;
    aim = null;
    cats[me].motion.aim(null);
    tellAct('aim', 0);
  }
  function letFly() {
    if (!aim) return false;
    const { t } = aim;
    const c = cats[me];
    const b = c.motion.body;
    const q = quarry(me);
    const dx = q.x - b.x;
    const dy = q.y - b.y;
    const d = hypot(dx, dy) || 1;
    const p = clamp((t - 0.15) / 1.05, 0, 1);
    const l = clamp(d - (q.cat ? 88 : 42 * (c.motion.tune.scale || 1) * c.size), q.cat ? 4 : 14, 90 + 260 * p);
    const n = (v) => Math.round(v * 1000) / 1000;
    const arg = { x: Math.round(b.x + dx / d * l), y: Math.round(min(H - 2, b.y + dy / d * l)), a: n(d > 12 ? atan2(dx, dy / P.SIN_E) : c.state ? c.state.yaw : 0.8), w: t < 0.15 ? 0.1 : 0.05, f: n(0.19 + l / 1250), h: Math.round(16 + 0.17 * l + 14 * p), p: n(p) };
    aim = null;
    lastFlyAt = clock;
    landing = { at: clock + arg.w + arg.f, p };
    prowling(me, 'strike', arg);
    tellAct('strike', arg);
    return true;
  }
  function prowling(slot, name, raw) {
    const m = cats[slot].motion;
    if (dangle || cats[slot].cover) return;
    if (name === 'aim') {
      if (raw) { theirAim = clock + 20; m.aim(quarry(slot)); } else m.aim(null);
      return;
    }
    if (!raw || typeof raw !== 'object') return;
    const z = { x1: fin(raw.x, -200, W + 200, m.body.x), y1: fin(raw.y, -200, H, m.body.y), yaw: fin(raw.a, -4, 4), wait: fin(raw.w, 0.03, 0.2, 0.05), fly: fin(raw.f, 0.15, 0.6, 0.3), apex: fin(raw.h, 5, 120, 30) };
    const p = fin(raw.p, 0, 1);
    m.pounce(z);
    setTimeout(() => noise(slot, 'jump', { gain: 0.5 + 0.4 * p }), z.wait * 1000);
    setTimeout(() => {
      if (m.act !== 'leap') return;
      noise(slot, p > 0.6 ? 'thud' : 'pat', { gain: 0.5 + 0.4 * p });
      dust(slot, 3 + Math.round(5 * p));
      if (p > 0.8) puffs.ring(z.x1 + 40 * Math.sin(z.yaw), z.y1 + 6);
    }, (z.wait + z.fly) * 1000);
  }
  function pounced(slot, p) {
    const c = cats[slot];
    const m = c.motion;
    const o = cats[1 - slot].motion.body;
    const d = hypot(m.body.x - o.x, m.body.y - o.y) || 1;
    const x = (m.body.x - o.x) / d;
    const y = (m.body.y - o.y) / d;
    if (m.asleep) m.start('wake');
    if (p > 0.7 && !/fly|dizzy|plop|leap/.test(m.act || '') && !c.cover) m.start('plop', { vx: x * 420, vz: y * 420 });
    else m.bump(x * (160 + 320 * p), y * 120, 0.5 + 0.5 * p);
    strokes((m.body.x + o.x) / 2, (m.body.y + o.y) / 2 - 42 * c.size, 7 + Math.round(4 * p), max(0.5, c.size));
    noise(slot, 'clap');
    if (p > 0.35) say(slot === me ? $('mine') : $('say'), slot, '！', 0.7);
  }
  function stepAim(dt) {
    for (const i of [0, 1]) if (cats[i].motion.act === 'aim') {
      const on = i === me ? !!aim : peer && clock < theirAim;
      cats[i].motion.aim(on ? quarry(i) : null);
      if (on) noise(i, 'rustle', { every: 0.42, gain: 0.22 * min(1, cats[i].size) });
    }
    if (aim) {
      aim.t += dt;
      if (cats[me].motion.act !== 'aim' || wish.open || gone || paintSession || set.mode === 'work' || aim.t > 6) giveUp();
      else if (clock > aim.told) { aim.told = clock + 5; tellAct('aim', 1); }
    }
    if (landing && clock >= landing.at) {
      const { p } = landing;
      const a = cats[me].motion;
      const b = cats[you()].motion.body;
      landing = null;
      if (a.act !== 'leap') return;
      const o = world.state.yarn;
      if (o && !o.gone && hypot(o.x - a.body.x, o.y - a.body.y) < 130) ask({ t: 'kick', ...swing() });
      else if (present() && set.mode !== 'work' && !cats[you()].cover && hypot(b.x - a.body.x, (b.y - a.body.y) * 1.5) < 128) {
        pounced(you(), 0.22 + 0.78 * p);
        if (peer) net.send(peerAble >= 2 ? { t: 'touch', how: 'pounce', p: Math.round((0.22 + 0.78 * p) * 100) / 100 } : { t: 'touch', how: 'punch' });
      }
    }
  }

  const pushes = [0, 0];
  const effort = [0, 0];
  const shift = window.CatPush.create();
  let press = null;
  let post = null;
  let reached = '';
  let pushTold = 0;
  let pulls = null;
  const free = (slot) => {
    const w = world.state;
    const c = cats[slot];
    return !(hand || dangle || hold || gone || wish.open || c.cover || c.holds === true || slot === me && aim || match() || w.rope && w.rope.hold[slot] >= 0 || /fly|dizzy|plop|nuzzle|leap|aim/.test(c.motion.act || ''));
  };
  function letUp() {
    press = pulls = null;
    shift.drop();
  }
  function stepPush(dt) {
    if (press) {
      press.t += dt;
      if (nuzzleOn && press.run > 12) nuzzleEnd();
      press.on = press.on || free(me) && (press.run > 12 && press.t > 0.09 || press.t > 0.4);
    }
    const b = cats[me].motion.body;
    const S = cats[me].motion.tune.scale;
    const busy = !!press && press.on && free(me);
    const v = both();
    shift.step(dt);
    post = busy ? shift.place(S, input[me], { l: v.l, r: v.r, top: v.top, low: H - 2 }) : null;
    if (!post) reached = '';
    else if (reached !== shift.side) {
      reached = hypot(b.x - post.x, b.y - post.y) < 30 * S ? shift.side : '';
      if (reached) noise(me, 'pat', { gain: 0.4 });
    }
    const now = busy && (!post || !!reached);
    if (now !== !!pushes[me] || now && clock > pushTold) {
      pushTold = clock + 2;
      if (peer && myState !== 'dnd') net.send({ t: 'act', name: 'push', arg: { on: now ? 1 : 0 } });
    }
    pushes[me] = now ? 1 : 0;
    const o = you();
    if (pushes[o] && (pushes[o] < clock || !peer || !free(o))) pushes[o] = 0;
    for (const i of [0, 1]) strain(i, dt);
  }
  function strain(i, dt) {
    const c = cats[i];
    const s = c.state;
    const z = c.motion.tune.scale;
    effort[i] = pushes[i] ? effort[i] + dt : 0;
    if (!pushes[i] || !s) return;
    if (c.pace > 90) noise(i, 'tap', { every: 0.24, gain: 0.35, rate: 0.8 });
    if (c.size < 0.6) return;
    const fx = Math.sin(s.yaw);
    const fy = Math.cos(s.yaw) * P.SIN_E;
    if (c.pace > 150 && random() < dt * 9) puffs.add('dust', s.x - fx * 26 * z, s.y - fy * 26 * z, -fx * (60 + 90 * random()), -20 - 40 * random());
    if (effort[i] > 0.9 && random() < dt * 0.9) puffs.add('sweat', s.x + c.head[0] - fx * 14 * z, s.y + c.head[1] - 20 * z, -fx * 70, -120);
  }
  function toRect(l, t, r, b) {
    const p = toStage(l, t);
    const q = toStage(r, b);
    return { l: p.x, t: p.y, r: q.x, b: q.y };
  }
  function moveNote(e) {
    const { el, dx, dy } = pulls;
    el.style.left = clamp(e.clientX - dx, 90 - el.offsetWidth, innerWidth - 90) + 'px';
    el.style.top = clamp(e.clientY - dy, 0, innerHeight - BAR - 40) + 'px';
    const q = el.getBoundingClientRect();
    shift.see(toRect(q.left, q.top, q.right, q.bottom));
  }

  function openMenu() {
    if ((!met && !ready) || dangle) return;
    const w = world.state;
    const off = (kind, v) => { picks.own.find((q) => q.kind === kind).el.disabled = v; };
    off('rope', !reachable() || !!(w.rope && (w.rope.hold[0] >= 0 || w.rope.hold[1] >= 0)));
    off('paper', !!(w.ball && !w.ball.read && !w.ball.gone));
    off('blanket', !!cats[you()].cover);
    off('yarn', !reachable() || !!w.yarn || peer && peerAble < 2);
    closeMenu();
    hush($('say'));
    hush($('mine'));
    aimWish(me, 260, 260, 280);
    wish.open = 'menu';
    wish.set = 'own';
    lead.show();
    picks.own.forEach((q, i) => {
      const late = 70 + i * 50;
      q.b.show(late);
      Sound.play('bubble', { after: late / 1000, every: 0, rate: 0.9 + i * 0.05 });
    });
    showNow();
    nowStrip.show(340);
    try { localStorage.setItem('duo-cats.knows', '1'); } catch {}
  }
  const sendFail = () => say($('mine'), me, net.pending >= 8 ? '没发出去：待发送的满 8 条了' : '没发出去：还没和 TA 配对或没连上', 3.8);
  function openPlace() {
    if ((!met && !ready) || dangle) return;
    closeMenu();
    hush($('say'));
    hush($('mine'));
    aimWish(you(), 160, 180, 200);
    wish.open = 'where';
    showWhere();
    lead.show();
    strip.show(100);
  }
  function aimWish(slot, room, half, need = room) {
    const q = input[me];
    const b = slot === me ? { x: q.x, y: min(H - 6, q.y + 14) } : cats[slot].motion.body;
    const top = toPage(b.x, b.y - 118);
    const foot = toPage(b.x, b.y + 16);
    const x = min(max(top[0], half), innerWidth - half);
    wish.who = slot;
    wish.flip = top[1] < need && innerHeight - foot[1] > max(top[1], room) ? -1 : 1;
    wish.at = wish.flip > 0 ? [x, max(top[1], room)] : [x, foot[1]];
    if (slot === me) cats[me].motion.thinking = true;
  }
  function closeMenu(chosen) {
    if (!wish.open) return;
    strip.hide();
    nowStrip.hide();
    if (wish.open === 'menu') {
      picks.own.forEach((q, i) => q.b.hide(q.kind === chosen ? 'pop' : 'fade', i * 22));
      if (chosen) Sound.play('pop');
    } else if (wish.open === 'write') sheetOfPaper.hide();
    else if (wish.open === 'set') panel.hide();
    if (chosen !== 'paper' && chosen !== 'set' || wish.open !== 'menu') lead.hide();
    wish.open = '';
    cats[me].motion.thinking = false;
    keyboard(false);
    if (cursorCtl) cursorCtl.sync();
  }
  $('menu').onclick = (e) => {
    const b = e.target.closest('button');
    if (!b || b.disabled) return;
    const kind = b.dataset.kind;
    closeMenu(kind);
    if (kind === 'paper') {
      wish.open = 'write';
      cats[me].motion.thinking = true;
      $('text').value = '';
      sheetOfPaper.show(60);
      const ready = keyboard(true, true);
      $('text').focus({ preventScroll: true });
      if (MAC) ready.then(() => { if (wish.open === 'write') $('text').focus({ preventScroll: true }); });
      return;
    }
    if (kind === 'set') { openSettings(); return; }
    if (kind !== 'blanket') { ask({ t: 'drop', kind }); return; }
    if (peer || met) {
      const sent = net.send(peer ? { t: peerState === 'dnd' ? 'later' : 'blanket', kind: 'blanket', at: Date.now() } : { t: 'mail', kind: 'blanket' });
      if (!sent) { sendFail(); return; }
    }
    cover(you());
  };

  const showWhere = () => {
    $('where').querySelector('p').textContent = `${ta()}在你这边${keptAs && peer ? '；' + thereAs() : ''}`;
    for (const b of $('where').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.where === set.where));
  };
  function live(where) {
    if (!WHERES.has(where)) return;
    set.where = where;
    showWhere();
    if (where === 'fixed') {
      const b = cats[you()].motion.body;
      set.spotX = Math.round(b.x + 12);
      set.spotY = Math.round(b.y + 8);
    }
    keep();
    tellState();
    if (where === 'fixed') say($('say'), you(), '拎起我，放哪儿都行', 3.6);
  }
  $('where').onclick = (e) => { const b = e.target.closest('button'); if (b) { closeMenu(); live(b.dataset.where); } };

  const tellState = () => net.send({ t: 'state', s: myState, m: gone ? 'away' : set.mode, w: set.where, z: myGirth(), v: ABLE });
  const thereAs = () => ({ corner: '你在那边只待在右下角', fixed: '你在那边被固定着', follow: '你在那边跟着鼠标' })[keptAs || 'follow'];
  function keptNow(how) {
    const was = keptAs;
    keptAs = how;
    if (how === was || !was && how === 'follow') return;
    say($('mine'), me, { corner: `${ta()}把你放在右下角了`, fixed: `${ta()}把你固定住了，不跟鼠标走`, follow: `${ta()}又让你跟着鼠标了` }[how], 3.8);
  }
  const doing = () => (peer ? `${ta()}${{ busy: '在用电脑', rest: '几分钟没动了', away: '走开了', dnd: peerMode === 'away' ? '把猫藏起来了' : '先不想被打扰' }[peerState] || '在'}${peerMode === 'work' && peerState !== 'dnd' ? '，工作模式' : ''}` : met ? `${ta()}不在线` : '还没配对，现在是陪练');
  function showNow() {
    $('now').replaceChildren(Object.assign(document.createElement('b'), { textContent: doing() }), ...(peer ? [document.createElement('br'), thereAs(), ...(net.line ? [document.createElement('br'), net.line] : [])] : []));
  }

  function makeTagSvg(kind) {
    const NS = 'http://www.w3.org/2000/svg';
    const el = (tag, attrs) => {
      const n = document.createElementNS(NS, tag);
      for (const [key, val] of Object.entries(attrs)) n.setAttribute(key, String(val));
      return n;
    };
    const svg = el('svg', { viewBox: '0 0 24 24' });
    if (kind === 'dnd') {
      svg.append(
        el('circle', { cx: 12, cy: 12, r: 11, fill: '#1c211d' }),
        el('path', { d: 'M15.6 15.2A6.2 6.2 0 1 1 10 6.2a5.2 5.2 0 0 0 5.6 9z', fill: '#f0b63a' }),
      );
      return svg;
    }
    svg.append(el('circle', { cx: 12, cy: 12, r: 11, fill: '#fffefb', stroke: '#1c211d', 'stroke-width': 1.6 }));
    if (kind === 'fixed') {
      svg.append(
        el('path', { d: 'M12 13.5V20', stroke: '#1c211d', 'stroke-width': 1.9, 'stroke-linecap': 'round' }),
        el('path', { d: 'M8.6 5h6.8l-1 1.5v3.3l2 2.3v1.4H7.6v-1.4l2-2.3V6.5z', fill: '#cf2b37', stroke: '#1c211d', 'stroke-width': 1.4, 'stroke-linejoin': 'round' }),
      );
    } else {
      svg.append(
        el('rect', { x: 5.5, y: 7, width: 13, height: 10, rx: 1.6, fill: 'none', stroke: '#1c211d', 'stroke-width': 1.6 }),
        el('rect', { x: 12.2, y: 12, width: 5.2, height: 4, rx: 0.8, fill: '#cf2b37' }),
      );
    }
    return svg;
  }
  const tags = ['tagme', 'tagyou'].map((id) => ({ el: $(id), kind: '', at: '' }));
  function showTags() {
    const want = [peer && keptAs !== 'follow' ? keptAs : '', peer && peerState === 'dnd' ? 'dnd' : met && set.where !== 'follow' ? set.where : ''];
    tags.forEach((q, i) => {
      const c = cats[i ? you() : me];
      const kind = gone || c.box.style.opacity === '0' || c.cover || inGame(i ? you() : me) ? '' : want[i];
      if (kind !== q.kind) {
        q.kind = kind;
        q.el.hidden = !kind;
        q.el.replaceChildren(...(kind ? [makeTagSvg(kind)] : []));
      }
      if (!kind) return;
      const b = c.motion.body;
      const [x, y] = toPage(b.x + 44 * c.size, b.y - 4);
      const to = `translate(${x.toFixed(1)}px, ${min(innerHeight - 24, y - 11).toFixed(1)}px)`;
      if (to !== q.at) q.el.style.transform = q.at = to;
    });
  }

  function openSettings(tab, why) {
    if (wish.open && wish.open !== 'set') closeMenu('set');
    hush($('say'));
    hush($('mine'));
    if (!wish.open) { aimWish(me, 40, 190, 440); lead.show(); }
    wish.open = 'set';
    cats[me].motion.thinking = true;
    if (tab) {
      const tabBtn = $('settings').querySelector(`[data-tab=${tab}]`);
      if (tabBtn) tabBtn.click();
    }
    showSettings();
    showPair(why);
    showLooks();
    if (!$('tab-look').hidden) { syncLookEditor(); renderLookPresets(); }
    panel.show(60, 0.35);
    if (cursorCtl) cursorCtl.sync();
  }
  $('tabs').onclick = (e) => {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    for (const q of $('tabs').children) q.setAttribute('aria-selected', String(q === b));
    for (const q of $('settings').querySelectorAll('section')) q.hidden = q.id !== 'tab-' + b.dataset.tab;
    if (b.dataset.tab === 'cat') showLooks();
    if (b.dataset.tab === 'look') { syncLookEditor(); renderLookPresets(); }
  };

  let told = '';
  let toldTill = 0;
  function diagnosis() {
    const s = net.state;
    if (!s) return '';
    const route = { direct: '直连', near: '局域网直连', tail: 'Tailscale', side: '虚拟局域网', relay: '中继' }[s.road];
    const phase = s.up ? '已连接' : s.online === false ? '服务不可达，正在重试' : s.dialing ? '正在连接' : '等待对方';
    const timing = s.up && route && Number.isFinite(s.ms) ? ` · ${s.ms} ms` : '';
    return [`双猫 0.4.3 · ${MAC ? 'macOS' : 'Windows'}`, phase, `路径  ${s.up ? route || '检测中' : '—'}${timing}`, `纸条  ${net.pending || 0} 条待发送或确认`].join('\n');
  }
  function showPair(news) {
    if (news !== undefined) { told = news; toldTill = performance.now() + 6000; }
    const why = performance.now() < toldTill ? told : '';
    const nets = $('nets');
    const farCode = net.far;
    if (nets.options.length !== net.nets.length) nets.replaceChildren(...net.nets.map((n) => new Option(n.name, n.ip)));
    const code = net.app || nets.value ? net.code(nets.value) : '';
    $('code').textContent = code || '没找到网络';
    $('code').className = code.length > 14 ? 'long' : '';
    for (const id of ['copycode', 'copylink']) $(id).disabled = !code;
    $('viarow').hidden = net.nets.length < 2;
    $('copylink').hidden = net.app;
    $('line').textContent = net.line + (net.hint || '');
    $('line').hidden = !net.line;
    $('connection').hidden = !net.state;
    $('diagnosis').textContent = diagnosis();
    $('leave').hidden = !farCode;
    $('joinrow').hidden = !!farCode;
    $('pairstate').textContent = farCode ? (peer ? `已经和${ta()}连上了` : linked && !net.app ? '连上了，等对方打开' : `正在找 ${farCode}`) : peer ? `已经和${ta()}连上了` : met ? `配对过了，等${ta()}打开` : net.app ? '把码告诉对方，对方在哪里上网都能连' : '把码告诉对方，或填对方的码';
    $('guest').hidden = !knocks;
    $('pairhint').textContent = why;
    $('pairhint').hidden = !why;
  }
  const selectText = (el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  };
  const copy = async (el, text, target) => {
    const was = el.textContent;
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; }
    catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;';
      document.body.append(ta);
      ta.select();
      try { ok = document.execCommand('copy'); } catch {}
      ta.remove();
      if (!ok) {
        if (target) selectText(target);
        else {
          const tmp = document.createElement('textarea');
          tmp.value = text;
          tmp.setAttribute('readonly', '');
          tmp.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;';
          document.body.append(tmp);
          tmp.select();
          tmp.addEventListener('blur', () => tmp.remove(), { once: true });
        }
        if (MAC) { keyboard(true, true); typeTill = performance.now() + 6000; }
      }
    }
    el.textContent = ok ? '好了' : MAC ? '按 ⌘C 复制' : '选中了';
    setTimeout(() => { el.textContent = was; }, ok ? 1400 : 3200);
  };
  $('copycode').onclick = () => copy($('copycode'), $('code').textContent, $('code'));
  $('copydiag').onclick = () => copy($('copydiag'), diagnosis(), $('diagnosis'));
  $('licenses').ontoggle = async () => {
    if (!$('licenses').open) return;
    try {
      const response = await window.fetch('src/upstream-license.txt');
      if (response.ok) $('license-text').textContent = await response.text();
    } catch {} // The bundled notice and license URL remain available offline.
  };
  $('copylink').onclick = () => copy($('copylink'), net.link($('nets').value));
  $('renew').onclick = () => showPair(net.renew() ? '换好了，原来的码不能用了' : '你是从对方的链接进来的，要在对方那边换');
  let knocks = '';
  let shut = '';
  $('letin').onclick = () => { const id = knocks; knocks = ''; net.welcome(id); showPair('好，等对方连进来'); };
  $('keepout').onclick = () => { shut = knocks; knocks = ''; showPair('拦住了。不放心就换一个码，再把新码告诉对方'); };
  $('leave').onclick = () => { net.leave(); showPair('断开了，现在用的是自己的码'); };
  function joinCode() { const why = net.join($('theircode').value); if (!why) $('theircode').value = ''; showPair(why); }
  $('join').onclick = joinCode;
  $('theircode').onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); joinCode(); } };
  $('theircode').oninput = (e) => {
    const t = e.target;
    const v = t.value.toUpperCase().replace(/[^0-9A-Z:]/g, '');
    if (t.selectionStart === t.value.length) t.value = v.includes(':') ? v : v.slice(0, net.letters).replace(new RegExp(`(.{${net.group}})(?=.)`, 'g'), '$1 ');
  };

  function showSettings() {
    const f = $('settings');
    f.small.value = set.small;
    f.other.value = set.other;
    for (const q of f.mode) q.checked = q.value === set.mode;
    for (const q of f.move) q.checked = q.value === set.move;
    for (const q of f.where) q.checked = q.value === set.where;
    f.performanceMode.value = set.performanceMode;
    f.feedback.checked = set.feedback;
    f.avoidTyping.checked = set.avoidTyping;
    f.volumeMeow.checked = set.volumeMeow;
    f.lag.value = -set.lag;
    f.sound.value = set.sound;
    f.dnd.checked = set.dnd;
    f.screens.checked = set.screens;
    f.visit.checked = set.visit;
    if (document.activeElement !== f.myname) f.myname.value = set.name;
    cats[me].motion.tune.lag = set.lag;
    if (f.cursor) for (const q of f.cursor) q.checked = q.value === set.cursor;
    if (f.cursorSize) { f.cursorSize.value = set.cursorSize; f.cursorSize.disabled = set.cursor === 'system'; }
    if (f.cursorStroke) { f.cursorStroke.value = set.cursorStroke; f.cursorStroke.disabled = set.cursor === 'system'; }
    if (f.cursorColor) { if (f.cursorColor.value !== set.cursorColor) f.cursorColor.value = set.cursorColor; f.cursorColor.disabled = set.cursor === 'system'; }
    const colorRow = $('cursorcolorrow');
    if (colorRow) colorRow.classList.toggle('cursor-off', set.cursor === 'system');
    const presets = $('cursorpresets');
    if (presets) for (const b of presets.querySelectorAll('[data-color]')) {
      b.disabled = set.cursor === 'system';
      const on = b.dataset.color === set.cursorColor;
      if (b.classList.contains('on') !== on) b.classList.toggle('on', on);
      if (b.getAttribute('aria-pressed') !== String(on)) b.setAttribute('aria-pressed', String(on));
    }
    if ($('cursorcolorreset')) $('cursorcolorreset').disabled = set.cursor === 'system';
  }
  // Fill colour presets + reset are buttons (type=color goes through the input listener below).
  const applyCursorColor = (raw) => {
    set.cursorColor = Cursor ? Cursor.normalizeColor(raw) : '#cf2b37';
    showSettings();
    if (cursorCtl) cursorCtl.previewOnly();
    keep();
  };
  if ($('cursorpresets')) $('cursorpresets').addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('[data-color]');
    if (b && !b.disabled) applyCursorColor(b.dataset.color);
  });
  if ($('cursorcolorreset')) $('cursorcolorreset').addEventListener('click', (e) => {
    e.preventDefault();
    if (!$('cursorcolorreset').disabled) applyCursorColor(Cursor ? Cursor.COLOR_DEFAULT : '#cf2b37');
  });
  $('settings').addEventListener('input', (e) => {
    const f = $('settings');
    const n = e.target.name;
    if (n === 'small' || n === 'other') set[n] = fin(f[n].value, 0.25, 1, set[n]);
    else if (n === 'where') { live(e.target.value); return; }
    else if (n === 'mode') { setMode(e.target.value); return; }
    else if (n === 'move') setMove(e.target.value);
    else if (n === 'performanceMode') set.performanceMode = perfMode(e.target.value);
    else if (n === 'feedback') {
      set.feedback = f.feedback.checked;
      if (!set.feedback) {
        giveUp();
        pointer.wheel.clear();
        clearTimeout(wheelTimer);
        wheelTimer = 0;
      }
    } else if (n === 'avoidTyping') {
      set.avoidTyping = f.avoidTyping.checked;
      if (!set.avoidTyping) typing = false;
    } else if (n === 'volumeMeow') set.volumeMeow = f.volumeMeow.checked;
    else if (n === 'lag') set.lag = fin(-f.lag.value, 0.03, 0.18, set.lag);
    else if (n === 'sound') { set.sound = Sound.volume = fin(f.sound.value, 0, 1, set.sound); noise(me, 'meow', { every: 0.5 }); }
    else if (n === 'dnd' || n === 'visit' || n === 'screens') set[n] = f[n].checked;
    else if (n === 'myname') { if (e.isComposing) return; set.name = f.myname.value.trim().slice(0, 8); net.send({ t: 'name', n: set.name }); }
    else if (n === 'net') { showPair(); return; }
    else if (n === 'theircode') return;
    else if (n === 'cursor') {
      if (Cursor && Cursor.CURSOR_STYLES.includes(e.target.value)) set.cursor = e.target.value;
      showSettings();
      if (cursorCtl) cursorCtl.userChanged();
    } else if (n === 'cursorSize') {
      set.cursorSize = fin(f.cursorSize.value, 0.75, 1.5, 1);
      if (cursorCtl) cursorCtl.previewOnly();
    } else if (n === 'cursorStroke') {
      set.cursorStroke = Cursor && Cursor.CURSOR_STROKES.includes(f.cursorStroke.value) ? f.cursorStroke.value : 'auto';
      if (cursorCtl) cursorCtl.previewOnly();
    } else if (n === 'cursorColor') {
      // Reject anything that is not strict #rrggbb (keeps previous valid colour).
      if (Cursor && Cursor.isCursorColor(f.cursorColor.value)) set.cursorColor = Cursor.normalizeColor(f.cursorColor.value);
      showSettings();
      if (cursorCtl) cursorCtl.previewOnly();
    }
    cats[me].motion.tune.lag = set.lag;
    if (n === 'small' || n === 'other') { trying = { small: 0, other: 0, [n]: clock + 1.2 }; if (set.mode === 'work') tellState(); }
    keep();
  });

  let whose = 'me';
  const tiny = document.createElement('canvas');
  let tinyR = null;
  let tinyName = '';
  const faces = L.LIST.map((q) => {
    const el = document.createElement('button');
    const c = document.createElement('canvas');
    el.type = 'button';
    el.dataset.look = q.id;
    const label = document.createElement('span');
    label.textContent = q.name;
    el.append(c, label);
    c.width = c.height = 128;
    $('looks').append(el);
    return { id: q.id, el, c, done: false };
  });
  function showLooks() {
    if (peer) whose = 'me';
    for (const b of $('whose').children) {
      b.setAttribute('aria-pressed', String(b.dataset.whose === whose));
      if (b.dataset.whose === 'mate') b.disabled = peer;
    }
    const now = whose === 'me' ? lookStore.get('me').base : lookStore.get('mate').base;
    for (const q of faces) q.el.setAttribute('aria-pressed', String(q.id === now));
    const catN = L.LIST.filter((q) => !L.dog(q.id)).length;
    const dogN = L.LIST.length - catN;
    $('lookhint').textContent = whose === 'mate' ? '离线伙伴的外观仅保存在本机' : peer ? `${ta()}在自己那边的「外观」页修改形象` : `${catN} 种猫 + ${dogN} 种犬可选，更多颜色与体型请到「外观」页`;
  }
  let perfAt = -Infinity;
  const perfLabels = { active: '活动', idle: '静止', sleep: '睡眠', remote: '远端活动', hidden: '隐藏' };
  function refreshPerf() {
    if (!$('perf-details').open) return;
    const now = performance.now();
    if (now >= perfAt && now - perfAt < 1000) return;
    perfAt = now;
    const {logicFps, pets} = window.CatPerformance.stats();
    const rows = [`逻辑更新  ${Math.round(logicFps)} Hz`];
    for (const i of [me, you()]) {
      const p = pets[i];
      if (!p) continue;
      rows.push(`${i === me ? '自己' : '伙伴'} · ${perfLabels[p.state] || '活动'}  ${Math.round(p.fps)} FPS`);
      if (p.width && p.height) rows.push(`  ${p.width} × ${p.height} px · ${p.oversample || 1}× 采样`);
    }
    $('perf-stats').textContent = rows.join('\n');
  }
  function drawFace() {
    const q = faces.find((z) => !z.done);
    if (!q) return;
    q.done = true;
    if (tinyName !== q.id) {
      tinyName = q.id;
      if (tinyR) tinyR.coat(q.id);
      else tinyR = window.CatRender.create(tiny, q.id);
    }
    const g = q.c.getContext('2d');
    const k2 = 1.02;
    const shape = P.solve({ ...P.SIT, headYaw: 0.22, headRoll: -0.05 }, -0.5, L.build(q.id));
    tinyR.render(shape, k2, 0, 0, 2, 0.4);
    g.clearRect(0, 0, 128, 128);
    g.drawImage(tiny, 62 - VIEW.left * k2, 118 - VIEW.up * k2);
  }
  $('whose').onclick = (e) => { const b = e.target.closest('button'); if (b && !b.disabled) { whose = b.dataset.whose; Sound.play('tick'); showLooks(); } };
  // Explicit breed click (including re-selecting the current breed): always the fixed standard
  // coat of that breed, never a rolled seed. Old saves keep their explicit seed until the user
  // either picks a breed or presses 恢复标准款.
  function chooseBreedFor(who, base) {
    const side = who === 'mate' && !peer ? 'mate' : 'me';
    return applyLocalLook(side, { base }, { immediate: true });
  }

  $('looks').onclick = (e) => {
    const b = e.target.closest('button');
    if (!b || !A.isBreedId(b.dataset.look, L)) return;
    chooseBreedFor(whose, b.dataset.look);
    const slot = whose === 'me' ? me : you();
    setTimeout(() => noise(slot, 'meow'), 160);
  };

  // --- 外观页：全部/猫咪/狗狗/我的预设 + 自由配色/体型滑杆 + 本地预设 + 实时预览 ---
  let lookFilter = 'all';
  const LOOK_FILTERS = ['all', 'cat', 'dog', 'mine'];
  let lookPresetLooks = new Map();
  // 缩略图只借用这一个独立渲染器和专用 custom-lookthumb 槽；SLOTS 里的五个手绘槽与联机同步都不参与。
  const LOOK_THUMB_SLOT = 'custom-lookthumb';
  const lookThumbs = {
    scratch: null, renderer: null, mode: 'idle', instances: 0,
    stage: null, stageCtx: null, cache: new Map(), queue: [],
    generated: 0, failed: 0, failedHard: false, lastError: '',
  };
  buildLookBreeds();
  syncLookFilterUI();
  let previewGl = null;
  let previewR = null;
  let previewCanvas = null;
  let previewCtx = null;
  let lookHintText = '';
  let lookHintTimer = 0;

  function lookSide() { return lookWho === 'mate' && !peer ? 'mate' : 'me'; }
  function buildLookBreeds() {
    const wrap = $('look-breeds');
    if (!wrap || wrap.children.length) return;
    for (const q of L.LIST) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.breed = q.id;
      const kind = L.dog(q.id) ? 'dog' : 'cat';
      b.dataset.kind = kind;
      b.dataset.species = kind;
      const thumb = document.createElement('canvas');
      thumb.className = 'look-breed-thumb';
      thumb.width = thumb.height = 96;
      thumb.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.className = 'look-breed-name';
      label.textContent = q.name;
      b.append(thumb, label);
      wrap.append(b);
    }
  }
  function lookCounts() {
    let cat = 0;
    for (const q of L.LIST) if (!L.dog(q.id)) cat += 1;
    return { cat, dog: L.LIST.length - cat, all: L.LIST.length };
  }
  function syncLookFilterUI() {
    if (!$('look-breeds')) return;
    const n = lookCounts();
    const presets = lookStore.listPresets().length;
    const wrap = $('look-breeds');
    wrap.hidden = lookFilter === 'mine';
    for (const b of wrap.querySelectorAll('button[data-breed]')) {
      const dog = b.dataset.kind === 'dog';
      b.hidden = lookFilter === 'mine' || (lookFilter === 'cat' && dog) || (lookFilter === 'dog' && !dog);
    }
    const titles = { all: `全部（${n.all} 种）`, cat: `猫咪（${n.cat} 种）`, dog: `狗狗（${n.dog} 种）`, mine: `我的预设（${presets} 个）` };
    if ($('look-filters')) for (const b of $('look-filters').querySelectorAll('button[data-look-filter]')) {
      const f = LOOK_FILTERS.includes(b.dataset.lookFilter) ? b.dataset.lookFilter : 'all';
      b.setAttribute('aria-pressed', String(f === lookFilter));
      b.title = titles[f];
    }
    if ($('look-presets')) $('look-presets').hidden = false;
  }
  function lookFilterSummary() {
    const n = lookCounts();
    if (lookFilter === 'cat') return `已筛选：猫咪（${n.cat} 种）`;
    if (lookFilter === 'dog') return `已筛选：狗狗（${n.dog} 种）`;
    if (lookFilter === 'mine') return `已筛选：我的预设（${lookStore.listPresets().length} 个，仅保存在本机）`;
    return `显示全部 ${n.all} 种宠物（${n.cat} 种猫 + ${n.dog} 种犬）`;
  }
  function setLookFilter(next) {
    if (!LOOK_FILTERS.includes(next)) return;
    lookFilter = next;
    syncLookFilterUI();
    queueLookThumbs();
    flashLookHint(lookFilterSummary());
  }
  function ensureLookThumbRenderer() {
    if (lookThumbs.failedHard) return null;
    if (lookThumbs.renderer) return lookThumbs.renderer;
    try {
      const scratch = document.createElement('canvas');
      scratch.width = scratch.height = 128;
      const stage = document.createElement('canvas');
      stage.width = stage.height = 128;
      const ctx = stage.getContext('2d');
      const renderer = window.CatRender.create(scratch, 'mo');
      if (!ctx || !renderer) throw new Error('缩略图画布不可用');
      lookThumbs.scratch = scratch;
      lookThumbs.stage = stage;
      lookThumbs.stageCtx = ctx;
      lookThumbs.renderer = renderer;
      lookThumbs.instances = 1;
      return renderer;
    } catch (e) {
      lookThumbs.failedHard = true;
      lookThumbs.failed += 1;
      lookThumbs.lastError = String(e && e.message || e);
      for (const q of lookThumbs.queue.splice(0)) {
        try { delete q.canvas.dataset.thumbQueued; q.canvas.dataset.thumbState = 'failed'; } catch {}
      }
      return null;
    }
  }
  function paintCachedLookThumb(canvas, key) {
    const img = lookThumbs.cache.get(key);
    if (!img || !canvas) return false;
    try {
      const ctx = canvas.getContext('2d');
      if (!ctx) return false;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.dataset.thumbKey = key;
      canvas.dataset.thumbState = 'cache';
      delete canvas.dataset.thumbQueued;
      delete canvas.dataset.thumbFailed;
      return true;
    } catch { return false; }
  }
  function enqueueLookThumb(key, kind, id, look, canvas) {
    if (!canvas || lookThumbs.failedHard) return;
    if (canvas.dataset.thumbKey === key || canvas.dataset.thumbFailed === key || canvas.dataset.thumbQueued === key) return;
    if (paintCachedLookThumb(canvas, key)) return;
    canvas.dataset.thumbQueued = key;
    lookThumbs.queue.push({ key, kind, id, look, canvas });
  }
  function queueLookThumbs() {
    if (!$('tab-look') || $('tab-look').hidden || lookThumbs.failedHard) return;
    if (lookFilter !== 'mine') {
      for (const b of $('look-breeds').querySelectorAll('button[data-breed]')) {
        if (b.hidden) continue;
        const c = b.querySelector('canvas.look-breed-thumb');
        if (c) enqueueLookThumb('breed:' + b.dataset.breed, 'breed', b.dataset.breed, null, c);
      }
    }
    for (const row of $('look-presets').querySelectorAll('.look-preset-item[data-preset-id]')) {
      const c = row.querySelector('canvas.look-preset-thumb');
      const look = lookPresetLooks.get(row.dataset.presetId);
      if (c && look) enqueueLookThumb('preset:' + row.dataset.presetId, 'preset', row.dataset.presetId, look, c);
    }
  }
  function pumpLookThumbs() {
    if (!$('tab-look') || $('tab-look').hidden || wish.open !== 'set' || $('settings').hidden || paintSession) return;
    if (lookThumbs.failedHard) return;
    let task = null;
    while (lookThumbs.queue.length) {
      const q = lookThumbs.queue.shift();
      if (!q.canvas || !q.canvas.isConnected) { if (q.canvas) delete q.canvas.dataset.thumbQueued; continue; }
      if (q.canvas.dataset.thumbQueued !== q.key) continue;
      if (q.canvas.dataset.thumbKey === q.key || q.canvas.dataset.thumbFailed === q.key) { delete q.canvas.dataset.thumbQueued; continue; }
      if (q.canvas.closest('[hidden]')) { delete q.canvas.dataset.thumbQueued; continue; }
      if (paintCachedLookThumb(q.canvas, q.key)) continue;
      delete q.canvas.dataset.thumbQueued;
      task = q;
      break;
    }
    if (!task) return;
    const renderer = ensureLookThumbRenderer();
    if (!renderer) {
      if (lookThumbs.failedHard) {
        task.canvas.dataset.thumbFailed = task.key;
        task.canvas.dataset.thumbState = 'failed';
      }
      return;
    }
    try {
      let coat, build;
      if (task.kind === 'breed') {
        coat = L.coat(task.id);
        build = L.build(task.id);
      } else {
        const bare = { ...task.look };
        // Bound texture uploads for the small preview only. Never modify the stored design.
        if (bare.paint?.marks.length > 4096) bare.paint = { plain: bare.paint.plain, marks: [] };
        L.install(LOOK_THUMB_SLOT, bare);
        coat = L.coat(LOOK_THUMB_SLOT);
        build = L.build(LOOK_THUMB_SLOT);
      }
      renderer.coat(coat);
      const k2 = 1.02;
      const shape = P.solve({ ...P.SIT, headYaw: 0.22, headRoll: -0.05 }, -0.5, build);
      const usedGl = renderer.render(shape, k2, 0, 0, 2, 0.4);
      lookThumbs.mode = usedGl ? 'webgl' : '2d';
      const g = lookThumbs.stageCtx;
      g.clearRect(0, 0, 128, 128);
      g.drawImage(lookThumbs.scratch, 62 - VIEW.left * k2, 118 - VIEW.up * k2);
      const copy = document.createElement('canvas');
      copy.width = copy.height = 128;
      copy.getContext('2d').drawImage(lookThumbs.stage, 0, 0);
      lookThumbs.cache.set(task.key, copy);
      lookThumbs.generated += 1;
      const dst = task.canvas.getContext('2d');
      dst.clearRect(0, 0, task.canvas.width, task.canvas.height);
      dst.drawImage(copy, 0, 0, task.canvas.width, task.canvas.height);
      task.canvas.dataset.thumbKey = task.key;
      task.canvas.dataset.thumbState = usedGl ? 'webgl' : '2d';
      delete task.canvas.dataset.thumbFailed;
    } catch (e) {
      lookThumbs.failed += 1;
      lookThumbs.lastError = String(e && e.message || e);
      task.canvas.dataset.thumbFailed = task.key;
      task.canvas.dataset.thumbState = 'failed';
    }
  }
  function refreshPresetActive() {
    if (!$('look-presets')) return;
    const cur = lookStore.get(lookSide());
    for (const row of $('look-presets').querySelectorAll('.look-preset-item[data-preset-id]')) {
      const look = lookPresetLooks.get(row.dataset.presetId);
      const active = !!look && A.sameLook(look, cur);
      row.classList.toggle('is-active', active);
      row.dataset.active = String(active);
      const btn = row.querySelector('.look-preset-apply');
      if (btn) btn.setAttribute('aria-pressed', String(active));
    }
  }
  function flashLookHint(text) {
    lookHintText = text;
    clearTimeout(lookHintTimer);
    lookHintTimer = setTimeout(() => { lookHintText = ''; syncLookEditor(); }, 2400);
    $('look-hint').textContent = text;
  }
  function renderLookPresets() {
    const wrap = $('look-presets');
    const list = lookStore.listPresets();
    lookPresetLooks = new Map(list.map((p) => [p.id, p.look]));
    const keep = new Set(list.map((p) => 'preset:' + p.id));
    for (const key of Array.from(lookThumbs.cache.keys())) {
      if (key.startsWith('preset:') && !keep.has(key)) lookThumbs.cache.delete(key);
    }
    if (!list.length) {
      const empty = document.createElement('p');
      empty.className = 'look-presets-empty';
      empty.setAttribute('role', 'status');
      empty.textContent = '还没有本地预设';
      wrap.replaceChildren(empty);
      syncLookFilterUI();
      queueLookThumbs();
      return;
    }
    const cur = lookStore.get(lookSide());
    wrap.replaceChildren(...list.map((p) => {
      const row = document.createElement('div');
      row.className = 'look-preset-item';
      row.dataset.presetId = p.id;
      const thumb = document.createElement('canvas');
      thumb.className = 'look-preset-thumb';
      thumb.width = thumb.height = 72;
      thumb.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.className = 'look-preset-label';
      label.textContent = p.name;
      label.title = p.name;
      if (p.look.paint?.marks.length > 4096) {
        thumb.title = '简化预览，复用后显示完整手绘';
        label.title += ' · ' + thumb.title;
        label.textContent = '简图 · ' + p.name;
      }
      const apply = document.createElement('button');
      apply.type = 'button';
      apply.className = 'look-preset-apply';
      apply.textContent = '复用';
      apply.title = '套用本地预设「' + p.name + '」';
      const active = A.sameLook(p.look, cur);
      row.classList.toggle('is-active', active);
      row.dataset.active = String(active);
      apply.setAttribute('aria-pressed', String(active));
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'look-preset-del';
      del.textContent = '删除';
      del.setAttribute('aria-label', '删除预设 ' + p.name);
      row.append(thumb, label, apply, del);
      return row;
    }));
    syncLookFilterUI();
    queueLookThumbs();
  }
  let previewDirty = true;
  let previewAt = -Infinity;
  function drawLookPreview() {
    const now = performance.now();
    const fps = set.performanceMode === 'eco' ? 8 : set.performanceMode === 'quality' ? 30 : 15;
    if (!previewDirty && now >= previewAt && now - previewAt < 1000 / fps - 0.5) return;
    previewAt = now;
    if (!previewGl) {
      previewGl = document.createElement('canvas');
      previewR = window.CatRender.create(previewGl, 'custom-preview');
      previewCanvas = $('look-preview');
      previewCtx = previewCanvas.getContext('2d');
    }
    if (previewDirty) {
      A.installSlot(L, 'custom-preview', lookStore.get(lookSide()));
      previewR.coat('custom-preview');
      previewDirty = false;
    }
    const pose = { ...P.SIT, headYaw: 0.22 + Math.sin(clock * 0.8) * 0.12, headRoll: -0.05 + Math.sin(clock * 0.6) * 0.03 };
    const shape = P.solve(pose, -0.5, L.build('custom-preview'));
    const k = 1.0;
    previewR.render(shape, k, 0, 0, set.performanceMode === 'eco' ? 1 : 2, 0.4);
    if (!previewCtx) return;
    previewCtx.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
    previewCtx.drawImage(previewGl, previewCanvas.width / 2 - VIEW.left * k, previewCanvas.height - 30 - VIEW.up * k);
  }
  function syncLookEditor() {
    previewDirty = true;
    if (!$('tab-look')) return;
    if (peer && lookWho === 'mate') lookWho = 'me';
    const side = lookSide();
    const cur = lookStore.get(side);
    refreshPresetActive();
    for (const b of $('look-who').querySelectorAll('button[data-look-who]')) {
      b.setAttribute('aria-pressed', String(b.dataset.lookWho === side));
      if (b.dataset.lookWho === 'mate') b.disabled = !!peer;
    }
    $('look-target-hint').textContent = peer
      ? side === 'me' ? '已联机：你的修改实时同步给 TA；对方外观由 TA 自己设置' : '已联机，不能修改对方外观'
      : side === 'mate' ? '正在编辑离线伙伴外观（仅保存在本机）' : '正在编辑我的形象外观（联机后自动同步给对方）';
    for (const b of $('look-breeds').querySelectorAll('button[data-breed]')) b.setAttribute('aria-pressed', String(b.dataset.breed === cur.base));
    // 恢复标准款只针对还留着旧显式 seed 的奶牛/三花：其它情况本来就已经是标准款。
    $('look-standard').hidden = !(A.hasPatternSeed(cur.base) && A.isSeedInt(cur.seed));
    $('look-paint').disabled = !!paintSession;
    for (const k of ['fur', 'accent', 'eye']) {
      const el = $('look-' + k);
      if (el.value.toLowerCase() !== cur[k]) el.value = cur[k];
    }
    for (const k of ['body', 'pupil', 'fluff']) {
      const el = $('look-' + k);
      if (Number(el.value) !== cur[k]) el.value = String(cur[k]);
      $('look-' + k + '-val').textContent = Math.round(cur[k] * 100) + '%';
    }
    $('look-hint').textContent = lookHintText || '预设保存在本机；手绘花色点「保存」后才发给对方，不发送指针信息。';
    if (!$('tab-look').hidden) {
      queueLookThumbs();
      try { drawLookPreview(); } catch (e) { console.error(e); }
    }
  }
  function commitLookControl() {
    lookStore.commit();
    keep();
    if (lookSide() === 'me') lookSync.flush();
  }

  // Mac 原生侧 feel 只有 3s 租期（desk_macos.rs 的 HIT_TIMEOUT）。编辑时不依赖主循环/原生光标消息
  // 驱动 sense()，单开一个只在编辑期间存在的定时器无条件续租；关闭与异常都必须清理。
  function stopPaintFeelTimer() {
    if (paintLeaseTimer !== null) { clearInterval(paintLeaseTimer); paintLeaseTimer = null; }
  }
  function startPaintFeelTimer() {
    stopPaintFeelTimer();
    if (!DESK || !MAC) return; // 只有 Mac 的 HIT 会过期；其它平台沿用 sense() 即可
    paintLeaseTimer = setInterval(() => {
      if (!paintSession || !DESK) { stopPaintFeelTimer(); return; }
      felt = JSON.stringify([true, null]);
      feltAt = performance.now();
      onMine = false;
      desk('feel', { solid: true, own: null });
      document.body.classList.remove('reach');
    }, 600);
  }

  // 手绘花色编辑器（src/paint-editor.js）。它的保存流程是先 onSave(paint)、再 close() 触发 onClose()，
  // 这里两种顺序都兼容：写数据与发网络只在 onSave 里做（未保存不发网），
  // onClose 只恢复桌面穿透、系统指针、焦点与设置面板，且必须幂等。
  function openPaintEditor() {
    if (paintSession) return paintSession.handle;
    const E = window.CatPaintEditor;
    if (!E || typeof E.open !== 'function') { flashLookHint('绘制组件未加载，请检查 paint-editor.js'); return null; }
    const side = lookSide(); // 'mate' 只在离线时可达；联机时一定是 'me'
    const wasSettings = wish.open === 'set';
    const settingsTab = (document.querySelector('#tabs [aria-selected="true"]') || {}).dataset;
    const session = { side, handle: null, done: false };
    paintSession = session;
    closeMenu(); // 收掉菜单/设置浮层，避免编辑器背后还挂着会抢指针的面板
    try { if (press) letUp(); } catch {}
    try { letGo(true); } catch {}
    try { endHand(); } catch {}
    try { giveUp(); } catch {}
    document.body.classList.add('paint-editing');
    // 编辑期间不隐藏系统光标；桌面下整窗变为实心可点，并把键盘焦点切过来好让 Esc/撤销生效。
    if (cursorCtl) cursorCtl.sync();
    if (DESK) { keyboard(true, true); sense(); }
    startPaintFeelTimer();
    const onClosed = () => {
      if (session.done) return;
      session.done = true;
      stopPaintFeelTimer();
      if (paintSession === session) paintSession = null;
      document.body.classList.remove('paint-editing');
      if (DESK) keyboard(false);
      if (cursorCtl) cursorCtl.sync();
      felt = '';
      sense();
      if (wasSettings) openSettings(settingsTab && settingsTab.tab || 'look');
      else { syncLookEditor(); showLooks(); }
    };
    try {
      session.handle = E.open({
        look: lookStore.get(side),
        onSave: (paint) => {
          // 离线伙伴的画途中对方联机：对方的花色归对方自己管，这次离线改动直接放弃，不写也不发。
          if (side === 'mate' && peer) {
            flashLookHint('对方已联机，离线伙伴的这次花色改动已放弃（未发送）');
            return;
          }
          // An empty overlay restores the breed markings unless plain fur was explicitly chosen.
          if (paint?.plain === false && Array.isArray(paint.marks) && !paint.marks.length) paint = null;
          if (applyLocalLook(side, { ...lookStore.get(side), paint }, { immediate: true, requireSave: true }) === false) return false;
          flashLookHint(side === 'me' && paint?.marks?.length > A.LOOK_REMOTE_MAX_POINTS
            ? '花色已保存到本机，笔迹过多，联机时对方只会看到基础外观'
            : '手绘花色已保存');
        },
        onClose: onClosed,
      });
    } catch (err) {
      console.error(err);
      onClosed();
      flashLookHint('绘制编辑器打开失败');
      return null;
    }
    if (!session.done) $('look-paint').disabled = true;
    return session.handle;
  }

  $('tab-look').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || b.disabled) return;
    const side = lookSide();
    if (b.dataset.lookWho) {
      if (b.dataset.lookWho === 'mate' && peer) return;
      lookWho = b.dataset.lookWho === 'mate' ? 'mate' : 'me';
      Sound.play('tick');
      syncLookEditor();
      showLooks();
      return;
    }
    if (b.dataset.lookFilter) {
      if (!LOOK_FILTERS.includes(b.dataset.lookFilter)) return;
      Sound.play('tick');
      setLookFilter(b.dataset.lookFilter);
      return;
    }
    if (b.dataset.breed && A.isBreedId(b.dataset.breed, L)) {
      chooseBreedFor(side, b.dataset.breed);
      setTimeout(() => noise(side === 'me' ? me : you(), 'meow'), 160);
      return;
    }
    if (b.id === 'look-standard') {
      const cur = lookStore.get(side);
      if (!A.isSeedInt(cur.seed)) return;
      const next = { ...cur };
      delete next.seed; // 只去掉旧 seed，保留配色、体型与手绘笔迹
      applyLocalLook(side, next, { immediate: true });
      flashLookHint('已恢复标准款花纹');
      return;
    }
    if (b.id === 'look-paint') {
      openPaintEditor();
      return;
    }
    if (b.id === 'look-reset') {
      applyLocalLook(side, { base: lookStore.get(side).base }, { immediate: true });
      flashLookHint('已恢复当前品种默认配色与体型');
      return;
    }
    if (b.id === 'look-save') {
      const input = $('look-preset-name');
      const saved = lookStore.savePreset(input.value, side);
      if (!saved) {
        flashLookHint('预设未保存，请检查本机存储空间后重试');
        return;
      }
      input.value = '';
      renderLookPresets();
      flashLookHint(`已保存本地预设「${saved.name}」（仅本机可见）`);
      return;
    }
    const row = b.closest('[data-preset-id]');
    if (!row) return;
    if (b.classList.contains('look-preset-apply')) {
      const look = lookStore.applyPreset(row.dataset.presetId, side);
      if (look) {
        applyLocalLook(side, look, { immediate: true });
        flashLookHint('已套用本地预设外观');
      }
    } else if (b.classList.contains('look-preset-del')) {
      lookStore.deletePreset(row.dataset.presetId);
      renderLookPresets();
      flashLookHint('已删除本地预设');
    }
  });
  $('tab-look').addEventListener('input', (e) => {
    e.stopPropagation();
    const t = e.target;
    const keys = { 'look-fur': 'fur', 'look-accent': 'accent', 'look-eye': 'eye', 'look-body': 'body', 'look-pupil': 'pupil', 'look-fluff': 'fluff' };
    const key = keys[t.id];
    if (!key) return;
    const raw = { ...lookStore.get(lookSide()), [key]: key === 'fur' || key === 'accent' || key === 'eye' ? t.value : Number(t.value) };
    applyLocalLook(lookSide(), raw, { persistNow: false });
  });
  $('tab-look').addEventListener('change', (e) => {
    e.stopPropagation();
    commitLookControl();
  });
  $('tab-look').addEventListener('submit', (e) => e.preventDefault());
  $('look-preset-name').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); $('look-save').click(); }
  });
  window.addEventListener('pagehide', () => { try { lookStore.commit(); keep(); } catch {} });
  $('settings').onsubmit = (e) => e.preventDefault();
  $('shut').onclick = () => closeMenu();
  let trying = { small: 0, other: 0 };
  $('write').onsubmit = (e) => {
    e.preventDefault();
    const text = $('text').value.trim().slice(0, 60);
    if (!text) return $('text').focus();
    const later = peer && peerState === 'dnd';
    const offline = met && !peer;
    if ((later || offline) && !net.send({ t: later ? 'later' : 'mail', kind: 'paper', text, at: Date.now() })) {
      sendFail();
      return $('text').focus();
    }
    Bubble.burst(...(sheetOfPaper.at.x ? [sheetOfPaper.at.x, sheetOfPaper.at.y] : toPage(HOME.x, H - 250)), 80, 60);
    closeMenu();
    $('text').blur();
    if (later) { say($('mine'), me, '纸条已加入发送队列', 3); return; }
    ask({ t: 'drop', kind: 'paper', text });
    if (offline) {
      if (world.state.ball) world.state.ball.mail = true;
      say($('mine'), me, '纸条已保存，重连后再发', 3);
    }
  };

  function openLetter() {
    const b = world.state.ball;
    if (!b) return;
    $('letter').querySelector('p').textContent = b.text;
    $('letter').querySelector('footer').textContent = (b.by === me ? '你写的' : `${ta()}写的`) + (b.at ? '，' + ago(b.at) : '');
    $('letter').hidden = false;
    const el = $('letter');
    const [x, y] = toPage(b.x, b.y);
    el.style.transform = `translate(${clamp(x - 125, 8, innerWidth - 258)}px, ${clamp(y - el.offsetHeight - 26, 8, innerHeight - el.offsetHeight - BAR - 12)}px)`;
    Sound.play('paper');
    ask({ t: 'open' });
  }
  const closeLetter = () => { if (!$('letter').hidden) ask({ t: 'close' }); $('letter').hidden = true; };

  let hold = null;
  const flick = { x: 0, y: 0, vx: 0, vy: 0, t: 0 };
  const swing = () => (performance.now() - flick.t > 90 ? { vx: 0, vy: 0 } : { vx: Math.round(flick.vx), vy: Math.round(flick.vy) });
  function under(p) {
    const w = world.state;
    if (w.ball && shownBall && !w.ball.gone && w.ball.hold < 0 && hypot(p.x - shownBall.x, p.y - shownBall.y) < 32) return { kind: 'paper' };
    if (w.rope && rope && !w.rope.gone && w.rope.hold[me] < 0) {
      let best = null;
      const any = rope.near(p.x, p.y) < 17;
      for (const end of [0, 1]) {
        if (w.rope.hold[you()] === end) continue;
        const q = rope.end(end);
        const d = hypot(p.x - q.x, p.y - q.y + 7);
        if ((d < 40 || any) && (!best || d < best.d)) best = { kind: 'rope', end, d };
      }
      if (best) return best;
    }
    for (const o of cloths) {
      const node = o.sim.sunk ? null : o.sim.near(p.x, p.y);
      if (node) return { kind: 'cloth', o, node };
    }
    return null;
  }
  function tapAway(t) {
    if (t.kind === 'cloth') {
      if (t.o.on >= 0) { if (t.o.on !== me && peer) net.send({ t: 'bare' }); uncover(t.o.on, 'pull'); }
      t.o.sim.toss((random() - 0.5) * 160, -300);
      t.o.sim.sink();
      return;
    }
    if (t.kind === 'paper' && !$('letter').hidden) $('letter').hidden = true;
    ask({ t: 'poke', kind: t.kind });
  }
  // A long muzzle can project beyond the usual hit box. Only extend the hit near the visible snout.
  function muzzleDistance(c, p, more = 0) {
    if (!c.state || !c.look.build.earHang) return Infinity;
    return hypot(p.x - c.mouth[0], p.y - c.mouth[1]) /
      (c.size * SCALE * (c.look.build.snout[2] + 2) + more);
  }
  const on = (slot, p, more = 0) => {
    const c = cats[slot];
    const b = c.motion.body;
    const s = max(0.3, c.size);
    return (abs(p.x - b.x) < 58 * s + more && p.y > b.y - 125 * s - more && p.y < b.y + 16 * s) || muzzleDistance(c, p, more) < 1;
  };
  const onCat = (p) => on(you(), p);
  const nearMine = (p) => {
    const c = cats[me];
    const b = c.motion.body;
    const s = max(0.35, c.size);
    return min(hypot((p.x - b.x) / (50 * s), (p.y - b.y + 54 * s) / (70 * s)), muzzleDistance(c, p));
  };
  const back = { on: false, rest: 0, still: 0, x: 0, y: 0, px: 0, py: 0, off: 0 };
  function comeBack(dt) {
    const p = input[me];
    const c = cats[me];
    const d = nearMine(p);
    const w = world.state;
    const moving = p.x !== back.px || p.y !== back.py;
    const nearer = moving && d < nearMine({ x: back.px, y: back.py });
    const tied = pushes[me] || w.rope && w.rope.hold[me] >= 0 || w.ball && w.ball.hold === me;
    back.px = p.x;
    back.py = p.y;
    if (!DESK || !inside() || set.mode === 'work' || typing || c.cover || dangle || tied) { back.on = false; back.still = 0; return; }
    if (back.on) {
      back.off = d < 1 || moving ? 0 : back.off + dt;
      if (d > max(1.4, back.rest + 0.15) || back.off > 1.2) { back.on = false; back.still = 0; }
    } else if (hypot(p.x - back.x, p.y - back.y) < 1.2) {
      back.still = c.motion.speed < 60 ? back.still + dt : 0;
      back.rest = d;
    } else if (back.still > 0.08 && (d < back.rest || d < 0.9) && d < 1.7 || nearer && d < 1.1 && c.motion.speed < 60 && hypot(flick.vx, flick.vy) < 260) {
      back.on = true;
      back.off = 0;
    } else {
      back.x = p.x;
      back.y = p.y;
      back.still = 0;
    }
  }
  function track(e) {
    if (cursorCtl) cursorCtl.move(e.clientX, e.clientY);
    const p = toStage(e.clientX, e.clientY);
    if (DESK) { const v = view(); p.x = clamp(p.x, v.l + 6, v.r - 6); p.y = clamp(p.y, v.top + 6, H - 2); }
    input[me].x = p.x;
    input[me].y = p.y;
    const now = performance.now();
    const gap = (now - flick.t) / 1000;
    if (gap > 0.004) {
      const ee = min(1, gap / 0.05);
      flick.vx += ((p.x - flick.x) / gap - flick.vx) * ee;
      flick.vy += ((p.y - flick.y) / gap - flick.vy) * ee;
      flick.x = p.x;
      flick.y = p.y;
      flick.t = now;
    }
    lastInput = now;
    moved = true;
    typing = false;
    return p;
  }
  function roam(e) {
    if (paintSession) return; // 编辑器打开时鼠标不遛猫
    const p = track(e);
    if (press) press.run = max(press.run, hypot(p.x - press.x, p.y - press.y));
    if (set.feedback && !hold && !press && !e.buttons) { const kind = cats[me].motion.feel(p.x, p.y); if (kind) doAct(kind); }
    if (hand) {
      hand.run += abs(p.x - hand.x);
      hand.x = p.x;
      if (!hand.mode && p.y < hand.y0 - 38 && hand.y0 - p.y > hand.run * 0.7) {
        hand.mode = 'lift';
        liftUp(you(), cats[you()].motion.body.y, true);
        if (peer && set.where !== 'fixed') net.send({ t: 'touch', how: 'lift' });
      } else if (!hand.mode && hand.run > 46) hand.mode = 'rub';
    }
    if (hold) {
      hold.moved = max(hold.moved, hypot(p.x - hold.x0, p.y - hold.y0));
      hold.trail.push([performance.now(), p.x, p.y]);
      if (hold.trail.length > 12) hold.trail.shift();
    } else document.body.classList.toggle('reach', !!under(p) || onCat(p));
  }
  addEventListener('pointermove', roam, { passive: true });
  addEventListener('pointerdown', (e) => {
    if (paintSession) return; // 交给 #paint-editor 自己处理，绝不落到猫身上
    const p = track(e);
    const ui = e.target.closest && e.target.closest('.float, .bar, #letter');
    if (!ui) { closeMenu(); closeLetter(); }
    if (e.button === 1) {
      if (!ui) { e.preventDefault(); if (!aim && lieInWait()) aim.here = true; }
      return;
    }
    if (ui || e.button !== 0) return;
    const t = under(p);
    if (!t && onCat(p) && set.mode !== 'work' && !cats[you()].cover && !dangle && !(world.state.rope && world.state.rope.tug)) {
      e.preventDefault();
      try { document.body.setPointerCapture(e.pointerId); } catch {}
      hand = { x: p.x, y0: p.y, run: 0, mode: '', told: 0, t: 0 };
      document.body.classList.add('holding');
      return;
    }
    if (!t) {
      tap(p, true, 'dom');
      const bar = press && !DESK && e.target.closest && e.target.closest('.note header');
      if (bar) {
        const el = bar.parentElement;
        const q = el.getBoundingClientRect();
        pulls = { el, dx: e.clientX - q.left, dy: e.clientY - q.top };
        e.preventDefault();
      }
      if (press) try { document.body.setPointerCapture(e.pointerId); } catch {}
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (document.activeElement) document.activeElement.blur();
    try { document.body.setPointerCapture(e.pointerId); } catch {}
    hold = { ...t, x0: p.x, y0: p.y, moved: 0, trail: [[performance.now(), p.x, p.y]], asked: false, at: performance.now() };
    if (t.kind === 'rope') { ask({ t: 'grab', kind: 'rope', end: t.end }); hold.asked = true; }
    document.body.classList.add('holding');
  }, true);
  function tap(p, here = false, source = 'dom') {
    if (aim) giveUp();
    const now = performance.now();
    if (!pointer.clicks.accept(source, now)) return;
    letUp();
    const w = world.state;
    const o = cats[you()];
    const b = o.motion.body;
    const onIt = set.mode !== 'work' && hypot(p.x - b.x, p.y - b.y + 45 * o.size) < 90 * o.size;
    if (set.feedback) doAct('swat', pointer.clicks.nextPaw(now));
    if (w.yarn) { ask({ t: 'kick', ...swing() }); return; }
    if (set.feedback && onIt && cats[me].size > 0.8 && !(w.rope && w.rope.tug)) {
      cats[you()].motion.bump((b.x >= p.x ? 1 : -1) * 160, 0, 0.5);
      if (peer && set.where === 'follow') net.send({ t: 'touch', how: 'punch' });
    }
    if (!onIt) press = { x: p.x, y: p.y, run: 0, t: 0, on: false, here };
  }
  function letGo(forced) {
    if (!hold) return;
    const h = hold;
    hold = null;
    document.body.classList.remove('holding', 'reach');
    if (forced) { if (h.kind === 'cloth' && h.moved > 8) h.o.sim.toss(0, 0); return; }
    const now = performance.now();
    const w = world.state;
    if (h.kind === 'paper' && h.moved < 6) { if (w.ball) openLetter(); return; }
    const a = h.trail.find((q) => now - q[0] < 90);
    const b = h.trail[h.trail.length - 1];
    const dt = a && b ? max((b[0] - a[0]) / 1000, 0.016) : 1;
    const vx = a ? (b[1] - a[1]) / dt : 0;
    const vy = a ? (b[2] - a[2]) / dt : 0;
    if (h.kind === 'cloth') { h.o.sim.hold(null); if (h.moved > 8) h.o.sim.toss(vx * 0.9, vy * 0.9); return; }
    if (h.asked) ask({ t: 'release', vx, vy });
  }
  for (const n of ['pointerup', 'pointercancel', 'blur']) {
    addEventListener(n, (e) => {
      if (paintSession) return;
      if (aim && (n !== 'pointerup' || e.button === 1)) {
        if (n === 'pointerup') letFly(); else giveUp();
        return;
      }
      if (press && press.here && (n !== 'pointerup' || e.button === 0)) letUp();
      letGo();
      endHand();
    });
  }
  addEventListener('pointermove', (e) => {
    if (paintSession) return;
    if (press && press.here && !(e.buttons & 1)) letUp();
    else if (pulls) moveNote(e);
  }, { passive: true });
  addEventListener('contextmenu', (e) => {
    if (paintSession) return; // 编辑器 root 自己 preventDefault；不弹猫菜单
    if (aim) giveUp();
    const p = toStage(e.clientX, e.clientY);
    if (e.target.closest('input, textarea') || e.target.closest('#settings, #letter')) return;
    e.preventDefault();
    if (e.target.closest('.float, .bar') || hold || hand) return;
    const q = under(p);
    if (q) {
      const o = world.state.ball;
      if (q.kind === 'paper' && o && !o.read && o.by !== me) { openLetter(); return; }
      if (q.kind === 'paper' && o && !o.read) say($('mine'), me, '收回来了', 1.6);
      tapAway(q);
    } else if (set.mode === 'work') return;
    else if (onCat(p)) openPlace();
    else { if (set.feedback) doAct('swat', -1); openMenu(); }
  }, true);
  addEventListener('dblclick', (e) => { if (paintSession) return; if (set.feedback && onCat(toStage(e.clientX, e.clientY)) && !e.target.closest('.float')) doAct('meow'); });
  let wheelAt = 0;
  let wheelTimer = 0, volumeAt = -Infinity;
  function emitWheel(px) {
    if (!set.feedback || gone || paintSession || aim) return;
    const q = clamp(px, -300, 300);
    if (!q) return;
    cats[me].motion.scroll(q);
    if (performance.now() - wheelAt > 120) {
      wheelAt = performance.now();
      if (peer && myState !== 'dnd') net.send({ t: 'act', name: 'scroll', arg: q });
    }
  }
  function pumpWheel(at = performance.now()) {
    if (!set.feedback || gone || paintSession || aim) {
      pointer.wheel.clear();
      if (wheelTimer) { clearTimeout(wheelTimer); wheelTimer = 0; }
      return;
    }
    const out = pointer.wheel.flush(at);
    if (out !== null) emitWheel(out);
    if (pointer.wheel.pending()) {
      if (!wheelTimer) wheelTimer = setTimeout(() => { wheelTimer = 0; pumpWheel(performance.now()); }, 30);
    } else if (wheelTimer) {
      clearTimeout(wheelTimer);
      wheelTimer = 0;
    }
  }
  function queueWheel(px) {
    if (!set.feedback || gone || paintSession || aim) return;
    const out = pointer.wheel.push(px, performance.now());
    if (out !== null) emitWheel(out);
    if (pointer.wheel.pending() && !wheelTimer) wheelTimer = setTimeout(() => { wheelTimer = 0; pumpWheel(performance.now()); }, 30);
  }
  function middleFeedback() {
    if (!set.feedback || gone || typing || wish.open === 'set' || hold || hand || dangle || press || nuzzleOn > clock) return;
    if (aim || clock - lastFlyAt < 0.3) return;
    if (!pointer.middle.accept(performance.now())) return;
    closeMenu();
    closeLetter();
    playAct(me, 'swat', 0);
  }
  function volumeChanged() {
    if (!set.volumeMeow || !set.feedback || gone) return;
    const now = performance.now();
    if (now - volumeAt < 320) return;
    volumeAt = now;
    noise(me, 'meow', { every: 0.45, gain: 0.8 });
  }
  addEventListener('auxclick', (e) => {
    if (paintSession) return;
    if (e.button !== 1 || !e.target.closest || e.target.closest('input, textarea, select, button, a, label, .float, .bar, .note, #letter, #settings')) return;
    middleFeedback();
  });
  addEventListener('wheel', (e) => {
    if (paintSession) return;
    if (!e.ctrlKey && e.target.closest && !e.target.closest('.note, #settings')) queueWheel(e.deltaY * (e.deltaMode === 1 ? 33 : 1));
  }, { passive: true });
  addEventListener('keydown', (e) => {
    if (paintSession) return; // Esc / 快捷键归编辑器处理
    lastInput = performance.now();
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') { giveUp(); closeMenu(); closeLetter(); }
    else if (e.target.matches('.note textarea') && e.key.length === 1) typing = true;
  });

  const desk = (name, args) => {
    if (!DESK) return Promise.resolve();
    return window.__TAURI__.core.invoke(name, args).catch((e) => console.error(name, e));
  };
  let typed = false;
  let felt = '';
  let feltAt = 0;
  let onMine = false;
  let typedAt = 0;
  let typeTill = 0;
  let petting = 0;
  let gone = false;
  let wake = '';
  const mouse = { x: 0, y: 0, raw: '' };
  // Custom pointer marker / native hide-lease. Purely local; never sent over net.
  cursorCtl = Cursor ? Cursor.createController({
    settings: set,
    desk: DESK,
    os: MAC ? 'mac' : DESK ? 'win' : 'web',
    invoke: DESK && MAC ? (name, args) => window.__TAURI__.core.invoke(name, args) : null,
    win: window,
    doc: document,
    root: $('cursor-mark'),
    note: $('cursor-note'),
    hint: $('cursorhint'),
    preview: $('cursor-preview-mark'),
    stage: $('cursor-stage'),
    body: document.body,
    isBlocked: () => !!paintSession || !!wish.open || gone || set.mode === 'away' || !$('letter').hidden,
  }) : null;
  if (cursorCtl) cursorCtl.attach();
  const inside = () => mouse.x >= 0 && mouse.y >= 0 && mouse.x < innerWidth && mouse.y < innerHeight;
  const TEXT = 'input[type=text], #theircode, #text';
  function keyboard(on, take = false) {
    if (paintSession && !on) return Promise.resolve(); // 编辑途中焦点归编辑器（Esc/快捷键），onClosed 清空后再释放
    typeTill = take ? performance.now() + 900 : 0;
    if (on !== typed || take) { typed = on; return desk('focus', { on, take }); }
    return Promise.resolve();
  }
  function touching(dt) {
    const p = input[me];
    if (set.mode === 'work' || pushes[me]) petting = 0;
    else if (!on(you(), p, petting >= 1 ? 8 : 0) || cats[you()].cover) petting = max(0, min(1, petting) - dt / 0.25);
    else if (petting < 1 && cats[you()].pace < 300 && performance.now() - lastInput < 250) petting += dt / 0.12;
    else if (petting >= 1) petting = 1.6;
  }
  function sense() {
    if (!DESK) return;
    if (paintSession) {
      // 整块大面板都在本窗口内：强制实心、不标 own，保证点击/滚轮不会穿到桌面或猫身上。
      const now = JSON.stringify([true, null]);
      const at = performance.now();
      onMine = false;
      if (now !== felt || MAC && at - feltAt >= 800) {
        felt = now;
        feltAt = at;
        desk('feel', { solid: true, own: null });
        document.body.classList.remove('reach');
      }
      return; // 不在这里改 keyboard：打开时已用 keyboard(true, true) 拿好焦点
    }
    const p = input[me];
    const el = inside() && (wish.open || !$('letter').hidden) ? document.elementFromPoint(mouse.x, mouse.y) : null;
    const solid = !gone && !!(hold || hand || press && press.here || el && el.closest('.float, #letter') || inside() && (under(p) || petting >= 1 && on(you(), p, 8) || MAC && set.mode !== 'work' && nearMine(p) < 1));
    let own = null;
    if (!gone && set.mode !== 'work' && (back.on || wish.open && wish.who === me)) {
      const b = cats[me].motion.body;
      const s = max(0.35, cats[me].size);
      const q = toPage(b.x, b.y - 54 * s);
      const n = (v) => Math.round(v * devicePixelRatio / 3) * 3;
      own = [n(q[0]), n(q[1]), n(50 * s * k), n(70 * s * k)];
    }
    const now = JSON.stringify([solid, own]);
    const at = performance.now();
    onMine = !solid && !!own && nearMine(p) < 1;
    if (now !== felt || MAC && solid && at - feltAt >= 800) {
      felt = now;
      feltAt = at;
      desk('feel', { solid, own });
      if (!solid) document.body.classList.remove('reach');
    }
    const writing = performance.now() < typeTill || !!(el && el.closest(TEXT)) || document.hasFocus() && !!document.activeElement && document.activeElement.matches(TEXT) && !!wish.open;
    if (writing !== typed) keyboard(writing);
  }
  let leaving = 0;
  function setMode(m) {
    if (!MODES.has(m)) return;
    giveUp();
    clearTimeout(leaving);
    resetFree();
    set.mode = m;
    if (cursorCtl) cursorCtl.sync();
    typing = false;
    keep();
    showSettings();
    tellState();
    if (m === 'away') {
      closeMenu();
      closeLetter();
      say($('mine'), me, MAC ? '躲起来啦，点菜单栏的小猫图标叫我' : '躲起来啦，连按三次右 Alt 叫我', 2);
      leaving = setTimeout(() => desk('mode', { mode: m }), 1700);
      return;
    }
    desk('mode', { mode: m });
    say($('mine'), me, m === 'work' ? '工作模式，不挡你' : '常驻，一直陪着你', 2.2);
  }
  function hear(m) {
    if (typeof m !== 'string' || !m.length) return;
    if (paintSession) {
      // 编辑途中仍然忽略桌面来的点击/滚轮/按键/光标跟随，只保留指针前后景状态同步。
      if (m === 'cursor:front' || m === 'cursor:back') { if (cursorCtl) cursorCtl.frontMessage(m); }
      return;
    }
    const native = Pointer.parseNative(m);
    if (native && native.type === 'volume') { volumeChanged(); return; }
    if (m === 'b1') {
      if (!set.feedback) return;
      lastInput = performance.now();
      if (wish.open !== 'set') closeMenu();
      closeLetter();
      if (!aim) { if (!lieInWait()) middleFeedback(); else aim.here = false; }
      return;
    }
    if (m === 'u1') { letFly(); return; }
    if (native && native.type === 'middle') { middleFeedback(); return; }
    const [x] = m.slice(1).split(' ').map(Number);
    const p = input[me];
    if (m === 'cursor:front' || m === 'cursor:back') { if (cursorCtl) cursorCtl.frontMessage(m); return; }
    else if (m === 'a') { lastInput = performance.now(); return; }
    if (m === 'next') { setMode({ stay: 'work', work: 'away', away: 'stay' }[set.mode]); return; }
    if (MODES.has(m)) { setMode(m); return; }
    if (/^(menu|pair|set)$/.test(m) && set.mode === 'away') setMode('stay');
    if (m === 'back' || /^(menu|pair|set)$/.test(m)) lastInput = performance.now();
    if (m === 'menu' || (native && (native.type === 'left' || native.type === 'right'))) typing = false;
    if (m === 'menu') { if (wish.open === 'menu' || wish.open === 'set') closeMenu(); else if (gone) wake = 'menu'; else openMenu(); }
    else if (m === 'pair' || m === 'set') { if (gone) wake = m; else openSettings(m === 'pair' ? 'pair' : undefined); }
    else if (m === 'hide' || m === 'back') {
      resetFree();
      gone = m === 'hide';
      if (gone) {
        giveUp();
        closeMenu();
        if (hold && hold.asked) ask({ t: 'release', vx: 0, vy: 0 });
        letGo(true);
        endHand();
        letUp();
        if (host) world.drop();
        myState = 'dnd';
        tellState();
        sense();
      } else {
        const action = wake;
        wake = '';
        if (action === 'menu') openMenu();
        else if (action) openSettings(action === 'pair' ? 'pair' : undefined);
        sense();
      }
      if (cursorCtl) cursorCtl.sync();
    } else if (m === 'k') { lastInput = performance.now(); if (set.avoidTyping && !wish.open) { typing = true; typedAt = lastInput; } }
    else if (m[0] === 'c') {
      const [cx, cy] = m.slice(1).split(' ').map(Number);
      if (Number.isFinite(cx) && Number.isFinite(cy)) {
        mouse.raw = m;
        mouse.x = cx / devicePixelRatio;
        mouse.y = cy / devicePixelRatio;
        if (cursorCtl) cursorCtl.move(mouse.x, mouse.y);
        roam({ clientX: mouse.x, clientY: mouse.y, buttons: 0 });
        comeBack(0);
        sense();
        tell(true);
      }
    } else if (m[0] === 'b') {
      if (!native || !['left', 'middle', 'right'].includes(native.type)) return;
      lastInput = performance.now();
      if (wish.open !== 'set') closeMenu();
      closeLetter();
      if (native.type === 'left') tap(p, false, 'native');
      else if (native.type === 'right') { if (aim) giveUp(); if (set.feedback) doAct('swat', -1); }
    } else if (m === 'u0') {
      if (press && !press.here) letUp();
    } else if (m[0] === 'f') {
      const q = m.slice(1).split(' ').map((v) => Number(v) / devicePixelRatio);
      if (press && q.length === 4 && q.every(Number.isFinite)) shift.see(toRect(...q));
    } else if (native && native.type === 'wheel') queueWheel(-native.value / 1.2);
  }
  if (DESK) {
    document.body.classList.add('desk');
    $('quit').hidden = $('moderow').hidden = $('screenrow').hidden = false;
    $('modehint').hidden = $('typingrow').hidden = false;
    if (MAC) $('modehint').textContent = '连按三次右 Option 切换模式';
    $('quit').onclick = () => desk('quit');
    const page = new window.__TAURI__.core.Channel();
    page.onmessage = hear;
    desk('desk', { page });
    desk('mode', { mode: set.mode });
    addEventListener('pointerdown', (e) => {
      const t = e.target.closest && e.target.closest(TEXT);
      if (!t) return;
      const ready = keyboard(true, true);
      if (MAC) ready.then(() => {
        if (document.activeElement === t || !document.activeElement || document.activeElement === document.body) t.focus({ preventScroll: true });
      });
    }, true);
    if (MAC) addEventListener('focusin', (e) => {
      const t = e.target && e.target.closest && e.target.closest(TEXT);
      if (!t) return;
      const ready = keyboard(true, true);
      ready.then(() => { if (document.activeElement === t) t.focus({ preventScroll: true }); });
    });
  }

  let tip = '';
  function status() {
    showStatus();
    if (tip !== $('who').textContent) desk('tip', { text: 'DuoCats：' + (tip = $('who').textContent) });
  }
  function showStatus() {
    $('who').textContent = !linked && ready ? (net.far ? `连不上${ta()}的电脑，正在重试` : '没有连上，正在重试') : peer ? { busy: `${ta()}在`, rest: `${ta()}在歇着`, away: `${ta()}走开了`, dnd: `${ta()}先不想被打扰` }[peerState] : met ? `${ta()}不在` : '还没有人来，先和陪练玩';
    $('invite').textContent = peer ? '设置' : '配对';
  }
  $('invite').onclick = () => { if (wish.open === 'set') closeMenu(); else openSettings(peer ? undefined : 'pair'); };

  let wanderAt = 0;
  let near = 0;
  function beside(c, o, p) {
    const b = o.motion.body;
    const rx = 46 * (c.size + o.size) + 4;
    const s = c.motion.tune.scale;
    if (hypot((p.x - b.x) / (rx + 30 * s), (p.y - b.y + 40 * o.size) / (45 + 65 * o.size)) >= 1) return p;
    return { x: b.x + (c.motion.body.x < b.x ? -1 : 1) * (rx - 40 * s), y: b.y + 3 };
  }
  function sightBounds() {
    const b = both();
    return { l: b.l, r: b.r, top: b.top, bottom: H };
  }
  function localTarget(playing, led) {
    const mine = cats[me], other = cats[you()], p = input[me];
    const scale = mine.motion.tune.scale;
    if (set.move === 'near') {
      pointer.wasLed = false;
      const q = Pointer.nearTarget(p, mine.motion.body, sightBounds(), { side: pointer.nearSide, scale });
      pointer.nearSide = q.side;
      return { x: q.x, y: q.y };
    }
    if (set.move === 'free') {
      const now = performance.now();
      const idle = (now - lastInput) / 1000;
      // Returning from partner-led (`led`) keeps the last roamed point instead of
      // snapping back to the local cursor before it has settled.
      const returning = pointer.wasLed;
      pointer.wasLed = false;
      if (!returning && idle < 2.6) {
        resetFree();
      } else {
        const blocked = !!(wish.open || hold || hand || dangle || press || pushes[me] || gone || typing || mine.cover || nuzzleOn > clock || playing);
        const asleep = !!(mine.motion.lying || mine.motion.asleep);
        const q = pointer.roam.tick({ now, idle: returning ? max(idle, 2.6) : idle, blocked, asleep, current: mine.motion.body, scale, sinE: P.SIN_E, bounds: sightBounds(), random: Math.random });
        if (q) freeTarget = q;
      }
      if (freeTarget) return freeTarget;
    } else if (pointer.wasLed) {
      pointer.wasLed = false;
    }
    return beside(mine, other, p);
  }
  const myGirth = () => (set.mode === 'work' ? max(set.small, set.other) : 1);
  const girth = () => max(myGirth(), peerGirth);
  const spot = { on: false, x: 0, y: 0, side: 1, bx: 0, by: 0, comes: false };
  const gave = { x: 0, y: 0 };
  const moves = { x: 0, y: 0, at: 0 };
  const roomy = (c, o) => 92 + 0.6 * (c.look.build.ahead + o.look.build.ahead);
  function aside(dt) {
    const p = input[me];
    const c = cats[me];
    const o = cats[you()];
    const b = sync.ahead;
    const a = c.motion.body;
    const g = girth();
    const rx = roomy(c, o) * g;
    const v = both();
    const run = hypot(p.x - moves.x, p.y - moves.y);
    if (run > 0) {
      moves.x = p.x;
      moves.y = p.y;
      moves.at = performance.now();
      const l = hypot(gave.x, gave.y);
      const f = max(0, 1 - run / (l + 20));
      gave.x *= f;
      gave.y *= f;
    }
    if (hypot((a.x - b.x) / rx, (a.y - b.y) / (68 * g)) > (pushes[you()] ? 2.2 : 1.4)) { const f = exp(-dt / 0.2); gave.x *= f; gave.y *= f; }
    if (pushes[me]) { spot.on = spot.comes = false; return { x: p.x + gave.x, y: p.y + gave.y }; }
    const busy = min(moves.at, sync.movedAt + sync.need) > performance.now() - 350;
    const comes = spot.comes = busy ? !me : moves.at > sync.movedAt + (me ? 30 : -30);
    if (hypot((p.x - b.x) / (rx + 36 * g), (p.y - b.y + 40 * g) / (110 * g)) >= (spot.on ? 1.12 : 1) || !comes && (busy || !spot.on)) { spot.on = false; return { x: p.x + gave.x, y: p.y + gave.y }; }
    if (comes && (run > 0 || !spot.on || hypot(b.x - spot.bx, b.y - spot.by) > 10)) {
      spot.bx = b.x;
      spot.by = b.y;
      if (!spot.on || abs(a.x - b.x) > 40) spot.side = a.x < b.x ? -1 : 1;
      if (b.x + spot.side * (rx + 40) < v.l || b.x + spot.side * (rx + 40) > v.r) spot.side = -spot.side;
      spot.x = b.x + spot.side * (rx + 5 - 42 * SCALE * g * Math.sin(0.72));
      spot.y = b.y + 2 + 42 * SCALE * g * P.SIN_E * Math.cos(0.72);
      gave.x = gave.y = 0;
    }
    spot.on = true;
    return spot;
  }
  const both = () => { const v = view(); const o = peer && theirs || v; return { l: max(v.l, o.l), r: min(v.r, o.r), top: max(v.top, o.top) }; };
  const inSight = (p) => { if (!peer) return p; const v = both(); return { x: clamp(p.x, v.l + 30, max(v.l + 30, v.r - 30)), y: clamp(p.y, v.top + 70, H - 4) }; };
  function place(asleep) {
    const v = view();
    const q = input[you()];
    const bx = (x) => clamp(x, v.l + 30, v.r - 30);
    const by = (y) => clamp(y, v.top + 70, H - 6);
    if (set.where === 'fixed') return { x: bx(set.spotX), y: by(set.spotY) };
    if (asleep || !present()) return HOME;
    if (set.where === 'corner') return { x: v.r - 60 - (v.r - v.l) * 0.24 * (1 - clamp(q.x / W, 0, 1)), y: H - 6 - (H - v.top) * 0.26 * (1 - clamp(q.y / H, 0, 1)) };
    return beside(cats[you()], cats[me], { x: bx(q.x), y: by(q.y) });
  }
  function steer(dt) {
    const w = world.state;
    const mine = cats[me];
    const other = cats[you()];
    const holding = (i) => !!(w.rope && w.rope.hold[i] >= 0 || w.ball && w.ball.hold === i);
    const ob = other.motion.body;
    const playing = holding(me) || inGame(me);
    for (const i of [0, 1]) {
      const how = w.ball && w.ball.hold === i ? true : pushes[i] ? 'push' : false;
      if (cats[i].holds !== how) { cats[i].holds = how; cats[i].motion.hold(how); }
    }
    const falling = w.ball && w.ball.hold < 0 && !w.ball.gone && w.ball.vy > 60 && w.ball.y < H - 170 || rope && w.rope && !w.rope.gone && rope.pts[13].y < H - 170 && w.rope.hold[0] < 0 && w.rope.hold[1] < 0 || cloths.some((o) => o.on >= 0 && !o.t);
    mine.motion.gaze = other.motion.gaze = falling ? 1 : 0;
    const hd = other.motion.body;
    other.motion.tune.watch = peer && set.where !== 'follow' && !away() && !inGame(you()) ? { x: input[you()].x - hd.x, y: input[you()].y - (hd.y - 60 * other.size) } : null;
    other.motion.tune.lag = peer ? clamp(0.07 - trip.rtt * 0.00018, 0.035, 0.07) : 0.07;
    mine.motion.tune.watch = null;
    const taken = nuzzleOn > clock || hand || aim || wish.open && wish.who === me;
    mine.motion.lead(null);
    if (post) {
      const S = mine.motion.tune.scale;
      onOwn = 0;
      mine.motion.waiting = false;
      mine.motion.tune.tight = 1;
      spot.on = false;
      gave.x = gave.y = 0;
      mine.motion.moveTo(post.x + Math.sin(post.yaw) * 42 * S, post.y + Math.cos(post.yaw) * 42 * P.SIN_E * S);
      if (pushes[me]) mine.motion.lead(post);
    } else if (mine.cover || taken) { onOwn = 0; mine.motion.waiting = false; }
    else {
      mine.motion.tune.sleepAfter = 14;
      // Pushing always chases the local pointer rather than near/free roaming or aside().
      const pushing = !!pushes[me];
      const to = playing || pushing ? input[me] : led ? aside(dt) : localTarget(playing, led);
      const roaming = !playing && !pushing && !led && set.move === 'free' && freeTarget && to === freeTarget;
      const { x, y } = inSight(to);
      mine.motion.tune.tight = led ? +(to !== spot) : roaming ? 0 : 1;
      onOwn = back.on && nearMine(input[me]) < 1 ? onOwn + dt : 0;
      mine.motion.waiting = back.on;
      other.motion.waiting = false;
      if (!back.on) mine.motion.moveTo(x, y);
    }
    const thing = w.rope && rope ? rope.pts[13] : w.ball ? shownBall : null;
    near = hypot(input[me].x - ob.x, input[me].y - (ob.y - 40)) < 130 ? near + dt : 0;
    const big = nuzzleOn > clock || rubbed > clock || dangle && dangle.slot === me || wish.open && wish.who === me || holding(me) || hold || mine.motion.act && !/wake|stretch|wash|scratch|yawn|sneeze/.test(mine.motion.act) || mine.motion.thinking || mine.cover || (led ? grown : near > 0.35) || petting >= 1
      || inGame(me) && inGame(you()) && hypot(mine.motion.body.x - ob.x, mine.motion.body.y - ob.y) < 320
      || inGame(me) && thing && hypot(input[me].x - thing.x, input[me].y - thing.y) < 260;
    const apart = hypot(mine.motion.body.x - ob.x, (mine.motion.body.y - ob.y) * 1.4);
    for (const i of [0, 1]) {
      cats[i].motion.tune.carry = 0;
      cats[i].motion.tune.wary = 0;
      cats[i].motion.tune.fond = !w.rope && present() && !away() ? 1 - P.smooth(110, 200, apart) : 0;
    }
    mine.goal = trying.small > clock ? set.small : big ? 1 : onOwn > 0.12 || pushes[me] ? max(0.7, set.small) : set.small;

    const caught = petting >= 1 || wish.open === 'where';
    other.goal = trying.other > clock ? set.other : nuzzleOn > clock || dangle || hand || caught || (led ? grown : near > 0.35) || other.cover || fetch || holding(you()) || other.motion.act && !/wake|stretch|wash|scratch|yawn|sneeze/.test(other.motion.act)
      || inGame(you()) && inGame(me) && hypot(mine.motion.body.x - ob.x, mine.motion.body.y - ob.y) < 320 || inGame(you()) && thing && hypot(input[you()].x - thing.x, input[you()].y - thing.y) < 260 ? 1 : pushes[you()] ? max(0.7, set.other) : set.other;
    other.motion.lead(null);
    if (led) {
      const q = sync.cat;
      other.motion.tune.sleepAfter = inGame(you()) ? 1e9 : away() ? 0.3 : 14;
      other.motion.moveTo(q.gx, q.gy);
      other.motion.lead(q);
    } else if (nuzzleOn > clock || dangle || other.cover) {
    } else if (inGame(you()) && present() && (w.rope || w.yarn || w.ball && (w.ball.hold === you() || w.ball.joined[me]))) {
      other.motion.moveTo(input[you()].x, input[you()].y);
      other.motion.tune.sleepAfter = 1e9;
    } else if (fetch) {
      fetch.t += dt;
      if (!fetch.got) {
        other.motion.moveTo(fetch.x, min(fetch.y, H - 8));
        if (hypot(other.mouth[0] - fetch.x, other.mouth[1] - fetch.y) < 60 || fetch.t > 3) { fetch.got = true; fetch.t = 0; }
      } else {
        const q = place(true);
        other.motion.moveTo(q.x, q.y);
        fetch.k = 1 - P.smooth(1.1, 1.7, fetch.t);
        if (!fetch.k) fetch = null;
      }
    } else {
      const sleepy = away();
      const q = place(sleepy);
      other.motion.tune.sleepAfter = sleepy ? 0.3 : 14;
      if (caught || wish.open) wanderAt = max(wanderAt, clock + 2);
      if (!sleepy && set.where === 'fixed' && peerState === 'busy' && clock > wanderAt) { wanderAt = clock + 9 + random() * 14; if (!other.motion.act) other.motion.start('stretch'); }
      if (!caught) other.motion.moveTo(q.x, q.y);
    }
    if (set.mode === 'work') { mine.goal = set.small; other.goal = set.other; }

    for (const i of [0, 1]) {
      const c = cats[i];
      const r = w.rope;
      if (r && r.tug) {
        uncover(i);
        const [x, y] = r.b[i];
        const [qx, qy] = r.b[1 - i];
        const q = c.pull || (c.pull = { x: c.motion.body.x, y: c.motion.body.y });
        const e = 1 - exp(-dt / (host ? 0.012 : 0.04));
        q.x += (x - q.x) * e;
        q.y += (y - q.y) * e;
        if (r.ten > 0.35) noise(i, 'creak', { every: 0.34, gain: 0.5 + 0.7 * r.ten, rate: 0.9 + 0.3 * i });
        c.motion.brace({ x: q.x, y: q.y, yaw: atan2(qx - x, 60), slip: r.slip[i], scrub: r.scrub[i], wind: r.wind[i], tired: 1 - P.smooth(0.05, 0.5, r.breath[i]) });
        c.slipAt += dt * (r.slip[i] * 18 + r.scrub[i] * 10);
        if (i === me && r.scrub[i] > 0.6) did.shake = true;
        if (c.slipAt > 1) {
          c.slipAt = 0;
          const s = Math.sign(qx - x);
          puffs.add('dust', x + s * (r.slip[i] > 0.3 ? 44 : -20), y - 3, (r.slip[i] > 0.3 ? s : -s) * (60 + random() * 120), -20 - random() * 50);
        }
        if (r.slip[i] > 0.15 && abs(q.x - (c.skidX === undefined ? q.x : c.skidX)) > 5) {
          const s = Math.sign(qx - x);
          for (const [oxx, oyy] of [[40, -1], [34, 6]]) puffs.skid(c.skidX + s * oxx, q.x + s * oxx, y + oyy);
          c.skidX = q.x;
        }
        if (r.slip[i] <= 0.15 || c.skidX === undefined) c.skidX = q.x;
        if ((r.scrub[i] > 0.5 || r.breath[i] < 0.3) && random() < dt * 7) puffs.add('sweat', x + c.head[0] + (random() - 0.5) * 24, y + c.head[1] - 26, (random() - 0.5) * 160, -140);
      } else if (c.pull) { c.pull = null; c.motion.brace(null); }
    }
  }

  let movedOn = 0;
  let calmTill = 0;
  let blinkAt = 8;
  let close = 0;
  let meetAt = 4;
  let brushAt = 0;
  function collide(dt) {
    const w = world.state;
    const a = cats[me];
    const b = cats[you()];
    const r = w.rope;
    if (nuzzleOn && clock >= nuzzleOn) nuzzleEnd();
    const off = (c) => c.motion.act === 'fly' || c.motion.act === 'nuzzle';
    if (nuzzleOn || dangle || off(a) || off(b) || r && r.tug) { close = 0; calmTill = clock + 2; return; }
    const size = (c) => (led ? girth() : c.size);
    const A = a.motion.body;
    const B = led ? sync.ahead : b.motion.body;
    const rx = [a, b].reduce((n, c) => n + (46 + 0.6 * c.look.build.ahead) * size(c), 0);
    const ry = 34 * (size(a) + size(b));
    let dx = B.x - A.x;
    const dy = B.y - A.y;
    if (abs(dx) + abs(dy) < 0.5) dx = 1;
    const d = hypot(dx / rx, dy / ry);
    const rolls = [a, b].map((c) => !!pushes[cats.indexOf(c)]);
    let shoved = null;
    if (rolls[0] !== rolls[1]) {
      const c = rolls[0] ? a : b;
      const s = rolls[0] ? 1 : -1;
      const z = size(c);
      const fx = Math.sin(c.motion.yaw);
      const fy = Math.cos(c.motion.yaw) * P.SIN_E;
      const l = hypot(fx, fy);
      const ux = fx / l;
      const uy = fy / l;
      const u = (dx * ux + dy * uy) * s;
      const v = (dy * ux - dx * uy) * s;
      const reach = 1 / hypot(ux / (rx + 14 * z), uy / (ry + 8 * z));
      const wide = 0.85 / hypot(uy / rx, ux / ry);
      if (u > 0 && u < reach && abs(v) < wide) shoved = { x: ux * s, y: uy * s, by: reach - u, sx: uy * v, sy: -ux * v };
    }
    if (d < 1 || shoved) {
      const nx = shoved ? shoved.x : dx / rx / d;
      const ny = shoved ? shoved.y : dy / ry / d;
      const weight = (c) => c.cover ? 1e4 : size(c) ** 2 * (c.motion.lying ? 4 : 1) * (1 + 0.7 * (c.look.heavy || 0)) * (c === b && petting >= 1 ? 40 : 1) * (rolls[c === b ? 1 : 0] ? 4 : 1);
      const rest = 1;
      const ma = weight(a) * (spot.comes ? 1 : rest);
      const mb = weight(b) * (spot.comes ? rest : 1);
      const px = shoved ? nx * shoved.by : nx * rx * (1 - d);
      const py = shoved ? ny * shoved.by : ny * ry * (1 - d);
      const va = a.motion.vel;
      const vb = led ? { x: B.vx, y: B.vy } : b.motion.vel;
      const l = hypot(nx, ny);
      const hit = ((va.x - vb.x) * nx + (va.y - vb.y) * ny) / l;
      const mine = mb / (ma + mb) * (led ? 1 - exp(-dt / (hit > 260 ? 0.003 : 0.03)) : 1);
      const to = spot.on ? spot : gave;
      A.x -= px * mine;
      A.y -= py * mine;
      if (led) { to.x -= px * mine; to.y -= py * mine; }
      else { B.x += px * ma / (ma + mb); B.y += py * ma / (ma + mb); }
      if (rolls[0] || rolls[1]) {
        calmTill = clock + 2;
        if (shoved) {
          const e = 1 - exp(-dt / 0.22);
          const x = shoved.sx * e;
          const y = shoved.sy * e;
          if (rolls[1]) { A.x += x; A.y += y; if (led) { to.x += x; to.y += y; } }
          else if (!led) { B.x += x; B.y += y; }
        }
        const i = rolls[0] ? you() : me;
        const by = rolls[0] ? va : vb;
        if (rolls[0] !== rolls[1] && clock > movedOn && (by.x * nx + by.y * ny) * (rolls[0] ? 1 : -1) > 60) {
          movedOn = clock + 6;
          if (cats[i].motion.asleep) cats[i].motion.start('wake');
          say(i === me ? $('mine') : $('say'), i, isDog(i) ? '汪？' : '诶诶诶', 1);
          noise(i, 'mew', { gain: 0.5 });
        }
      } else if (hit > 450 && clock > calmTill) {
        calmTill = clock + 2;
        const go = min(hit, 1500) * 0.55;
        const hard = min(1, hit / 1600);
        a.motion.bump(-nx / l * go * mb / (ma + mb) * 1.4, -ny / l * go * 0.6 * mb / (ma + mb), hard);
        b.motion.bump(nx / l * go * ma / (ma + mb) * 1.8, ny / l * go * 0.6 * ma / (ma + mb), hard * min(1, ma));
        strokes((A.x + B.x) / 2, (A.y + B.y) / 2 - 40, 5, max(0.5, min(a.size, b.size)));
        noise(me, hard > 0.6 ? 'thud' : 'pat', { gain: 0.3 + 0.35 * hard });
      }
    }
    for (const c of cats) {
      const q = c.motion.body;
      const was = c.was || q;
      c.pace = (c.pace || 0) + (hypot(q.x - was.x, q.y - was.y) / dt - (c.pace || 0)) * (1 - exp(-dt / 0.12));
      c.was = { x: q.x, y: q.y };
    }
    const quiet = a.pace < 60 && b.pace < 60 && !a.motion.act && !b.motion.act && !a.cover && !b.cover && !b.motion.asleep;
    const may = clock > meetAt && !hold && !wish.open && !typing && !(w.rope && !w.rope.gone) && !a.cover && !b.cover && !rolls[0] && !rolls[1] && peerState !== 'dnd' && set.mode !== 'work';
    if (d < 1.12 && a.pace > 130 && clock > brushAt && clock > calmTill && !b.motion.asleep && !rolls[0] && !rolls[1]) {
      brushAt = clock + 5;
      calmTill = clock + 2;
      const x = (A.x + B.x) / 2;
      const y = (A.y + B.y) / 2 - 78 * min(a.size, b.size);
      puffs.heart(x, y, x + (random() - 0.5) * 40, y - 34, 0.9, 1.5);
      noise(floor(random() * 2), 'trill', { gain: 0.55 });
    }
    close = d < 1.6 && quiet && may && clock > calmTill ? close + dt : 0;
    if (d < 2.1 && quiet && !wish.open && clock > blinkAt) {
      blinkAt = clock + 12 + random() * 14;
      a.motion.slowBlink();
      setTimeout(() => b.motion.slowBlink(), 900);
    }
    if (close > 0.7 && botOn() && set.visit) {
      close = 0;
      meetAt = clock + 12;
      nuzzleStart();
    } else if (close > 0.7 && peer) {
      close = 0;
      meetAt = clock + 12;
      const x = (A.x + B.x) / 2;
      const y = (A.y + B.y) / 2 - 76 * min(a.size, b.size);
      puffs.heart(x, y, x, y - 44, 1.2, 1.7);
      noise(me, 'trill', { gain: 0.6 });
    }
  }

  const POINTS = [1e9, 150e3, 52e3, 26e3, 14e3];
  function finely(w, h) {
    const most = POINTS[level];
    return w * h * 4 <= most ? [2, 1] : [1, Math.min(1, Math.sqrt(most / (w * h)))];
  }
  let level = cats[0].draw.soft ? 3 : 0;
  const fxOn = [false, false];
  function petPerfState(c, i, s) {
    if (gone || ((!DESK || set.mode === 'work') && c === cats[me] && typing && !hold)) return 'hidden';
    const m = c.motion;
    const moving = m.speed > 4 || abs(s.air || 0) > 0.4 || abs(c.size - c.goal) > 0.002 || abs(c.sizeV) > 0.01;
    const interacting = m.pressed || c.holds || dangle && dangle.slot === i || hand && c === cats[you()] || petting > 0 && c === cats[you()];
    // Holding a pet down can put it to sleep. A wake or actual drag takes priority.
    if ((s.sleep > 0.5 || m.asleep) && m.act !== 'wake' && !moving && !(dangle && dangle.slot === i)) return 'sleep';
    if (m.act || moving || interacting) return peer && i !== me ? 'remote' : 'active';
    return 'idle';
  }
  function fxShown(f) {
    return f.sleep > 0.6 || f.hearts > 0.01 || f.purr > 0.01 || f.hiss > 0.01 || f.howl > 0.01 || f.stars > 0.01 || f.meow > 0.01 || f.anger > 0.01 || f.drop > 0.01 || f.huh > 0.01;
  }
  function drawCat(c, dt, nowMs) {
    c.sizeV += (320 * (c.goal - c.size) - 26 * c.sizeV) * dt;
    c.size = max(0.2, c.size + c.sizeV * dt);
    const S = c.motion.tune.scale = SCALE * c.size;
    let s = c.motion.update(dt);
    if (c === cats[me]) s = sync.mine(s, c.motion.yaw);
    const i = cats.indexOf(c);
    c.state = s;
    const hidden = (!DESK || set.mode === 'work') && c === cats[me] && typing && !hold;
    c.box.style.opacity = hidden ? 0 : 1;
    const fat = c.look.heavy === 1;
    listen(c, i, dt);
    const state = petPerfState(c, i, s);
    const pm = Perf.MODES[set.performanceMode] || Perf.MODES.balanced;
    const full = devicePixelRatio || 1;
    const [wantSamples, share] = finely((VIEW.left + VIEW.right) * S * k * full, (VIEW.up + VIEW.down) * S * k * full);
    const samples = pm.samples == null ? wantSamples : min(wantSamples, pm.samples);
    const d = full * share * pm.resolution;
    Perf.noteSurface(i, Math.ceil((VIEW.left + VIEW.right) * S * k * d), Math.ceil((VIEW.up + VIEW.down) * S * k * d),
      samples, c.look, c.appearanceBase, c.draw.state, c.draw.soft, c.draw.plain);
    const due = Perf.petDue(i, state, dt, nowMs);
    const shape = P.solve(s.pose, s.yaw, c.look.build);
    c.round = [];
    for (const q of [0, 22]) for (let u = 0; u <= 1; u += 0.25) {
      const o = q * 4;
      const m = (n) => shape.a[o + n] + (shape.b[o + n] - shape.a[o + n]) * u;
      c.round.push([s.x + m(0) * S, s.y - m(1) * S, m(3) * S]);
    }
    c.rear = -s.side * (fat ? 42 : 44) * S / SCALE;
    c.air = s.air;
    c.mouth = [s.x + shape.mouthAt[0] * S, s.y - s.air - shape.mouthAt[1] * S];
    c.head = [shape.head[0] * S, -shape.head[1] * S];
    if (!due) return;
    if (s.air > 1) T.shade(under2d, s.x, s.y, s.air, c.size);
    const [ax, ay] = toPage(s.x, s.y - s.air);
    const px = (ax - VIEW.left * S * k) * d;
    const py = (ay - VIEW.up * S * k) * d;
    const ix = floor(px);
    const iy = floor(py);
    const usedGl = c.draw.render(shape, S * k * d, px - ix, py - iy, samples, s.air > 1 ? 0 : 1);
    Perf.recordDraw(i, nowMs, c.draw.canvas.width, c.draw.canvas.height, usedGl ? c.draw.lastSamples : 1);
    const fxc = c.fx.canvas;
    c.box.style.transform = `translate(${ix / d}px, ${iy / d}px)`;
    c.box.style.zIndex = floor(s.y) + (s.air > 20 ? 900 : 0);
    // CSS footprint follows the current pixel density even without visible effects.
    if (fxc.width !== c.body.width || fxc.height !== c.body.height || c.drawDensity !== d) {
      c.drawDensity = d;
      if (fxc.width !== c.body.width) fxc.width = c.body.width;
      if (fxc.height !== c.body.height) fxc.height = c.body.height;
      for (const q of [c.body, fxc]) { q.style.width = c.body.width / d + 'px'; q.style.height = c.body.height / d + 'px'; }
    }
    const showFx = fxShown(s.fx);
    if (showFx || fxOn[i]) {
      const g = c.fx;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, fxc.width, fxc.height);
      if (showFx) {
        g.setTransform(S * k * d, 0, 0, S * k * d, VIEW.left * S * k * d, VIEW.up * S * k * d);
        window.CatFx.drawFx(g, s.fx, s.side, clock, shape.head);
      }
      fxOn[i] = showFx;
    }
  }

  const over = $('over').getContext('2d');
  const under2d = $('under').getContext('2d');
  const sentAt = { x: NaN, y: NaN, rest: 0, cat: [], d: 0 };
  let shown = true;
  let onOwn = 0;
  let roams = false;
  function tell(news) {
    const now = performance.now();
    const b = sync.word(now);
    if (!peer || !b || myState === 'dnd') return;
    const x = Math.round(input[me].x);
    const y = Math.round(input[me].y);
    const was = sentAt.cat;
    const g = cats[me].motion.goal;
    const quick = sync.lag > 0 || inGame(me);
    const fresh = x !== sentAt.x || y !== sentAt.y || !(hypot(b[0] - was[0], b[1] - was[1]) < 0.05 && abs(b[4] - was[4]) < 0.01) || sync.need !== sentAt.d;
    if (now - lastPointer < (fresh ? news ? quick ? 8 : 14 : quick ? 3 : 9 : [50, 120, 250, 1000][min(3, sentAt.rest)])) return;
    const v = now - flick.t < 40 ? swing() : { vx: 0, vy: 0 };
    const d = sync.need;
    if (abs(g.x - x) + abs(g.y - y) > 1.5) b.push(Math.round(g.x * 10) / 10, Math.round(g.y * 10) / 10);
    lastPointer = now;
    if (net.send({ t: 'p', x, y, vx: v.vx, vy: v.vy, b, d, ...stamp() }) !== false) Object.assign(sentAt, { x, y, cat: b, d, rest: fresh ? 0 : sentAt.rest + 1 });
  }

  const sizes = () => cats.map((c) => (c.motion.act === 'fly' || c.cover ? 0 : max(0.8, c.size)));
  function drawYarn(dt, g) {
    const w = world.state;
    if (!w.yarn) { shownYarn = null; return; }
    const o = host || w.yarn.gone || w.yarn.goal >= 0 || !world.ahead.yarn ? w.yarn : world.ahead.yarn;
    if (!shownYarn || shownYarn.id !== o.id) shownYarn = { id: o.id, x: o.x, y: o.y, z: o.z, look: T.yarn() };
    const q = shownYarn;
    if (abs(o.z - q.z) > 260 || hypot(o.x - q.x, o.y - q.y) > 420) Object.assign(q, { look: T.yarn(), x: o.x, y: o.y, z: o.z });
    const e = host ? 1 : 1 - exp(-dt / 0.028);
    const on = host ? 0 : 0.028;
    q.x += (o.x + o.vx * on - q.x) * e;
    q.y += (o.y + o.vy * on - q.y) * e;
    q.z += (o.z - q.z) * e;
    q.look.update(dt, q.x, q.y, q.z);
    if (!o.gone) q.look.floor(under2d, q.x, q.y, q.z);
    const behind = q.z < 60 && cats.some((c) => c.motion.body.y > q.y + 26 && abs(c.motion.body.x - q.x) < 80 * c.size && c.motion.body.y - q.y < 130);
    q.look.draw(behind ? under2d : g, q.x, q.y, q.z);
  }

  let inLoop = false;
  let frameNow = 0;
  function frame(dt) {
    const nowMs = performance.now();
    if (document.hidden || gone) { Perf.beginLogic(nowMs, true); return; }
    Perf.recordLogic(nowMs, !inLoop);
    clock += dt;
    frameNow = nowMs;
    pumpWheel(performance.now());
    const idle = (performance.now() - lastInput) / 1000;
    const s = set.dnd || gone ? 'dnd' : idle < 45 ? 'busy' : idle < 240 ? 'rest' : 'away';
    if (s !== myState) { myState = s; tellState(); }
    foresee();
    if (hold && hold.kind === 'paper' && !hold.asked && hold.moved >= 6) { hold.asked = true; ask({ t: 'grab', kind: 'paper' }); }
    const wool = set.dnd || clock < 1.5 ? -1 : inbox.findIndex((q) => q.kind === 'blanket');
    if (wool >= 0) {
      const q = inbox[wool];
      inbox = inbox.filter((o) => o.kind !== 'blanket');
      cover(me, q.at);
    } else if (inbox.length && !set.dnd && !(world.state.ball && !world.state.ball.read) && !cats[me].cover && clock > 1.5 && $('letter').hidden) {
      const q = inbox.shift();
      ask({ t: 'drop', kind: 'paper', text: q.text, at: q.at, by: you() });
    }

    if (host) {
      if (botOn()) {
        const b = cats[you()].cover;
        if (!b) peerState = bot.update(dt, { ...world.state, field: world.field }, rope ? [rope.end(0), rope.end(1)] : [{ x: 0, y: 0 }, { x: 0, y: 0 }], cats.map((c) => c.motion.body));
        input[you()].x = bot.p.x;
        input[you()].y = bot.p.y;
        if (b && b.t > 7) { uncover(you()); bot.wake(); setTimeout(() => cats[you()].motion.start('purr'), 900); }
      }
      const v = view();
      const o = theirs || v;
      const f = world.field;
      for (const i of [0, 1]) world.busy[i] = !!(nuzzleOn > clock || dangle || cats[i].cover || cats[i].motion.act && !/wake|stretch|wash|scratch|yawn|sneeze|shake/.test(cats[i].motion.act));
      f.l = max(v.l, o.l);
      f.r = min(v.r, o.r);
      f.top = max(v.top, o.top);
      f.sky = min(v.top, o.top);
      world.step(dt, input, cats.map((c) => c.motion.body), [me === 0 || present(), me === 1 || present()], sizes());
      if (world.state.rope && rope && ropeId === world.state.rope.id && !world.state.rope.gone && world.state.rope.hold[0] < 0 && world.state.rope.hold[1] < 0 && rope.out(f.l, f.r)) world.request(me, { t: 'lost', id: ropeId }, false);
    } else if (peer) world.ahead.step(performance.now() / 1000, dt, cats.map((c) => c.motion.body), [true, true], sizes(), guess);
    const w = world.state;
    const now = performance.now();
    if (peer) {
      const any = !!(w.rope || w.ball || w.yarn);
      if (any) sentEmpty = 0;
      if (host && now - lastSent > (any ? 13 : 60) && sentEmpty < 4) {
        lastSent = now;
        if (!any) sentEmpty++;
        net.send({ t: 'w', s: world.pack(), ...stamp() });
      }
    }
    if (hold && hold.kind === 'rope' && hold.asked && !w.rope) letGo(true);
    if (match() && !w.yarn.joined[me] && w.yarn.z < 120 && clock > joinAt && hypot(input[me].x - w.yarn.x, input[me].y - w.yarn.y) < 120) { joinAt = clock + 0.4; ask({ t: 'join', kind: 'yarn' }); }

    const d = devicePixelRatio || 1;
    const g = over;
    const full = !!(w.rope || w.ball || w.yarn || goalShow > 0.01 || fetch || rope || cloths.length || puffs.any || dangle || gauge > 0.01 ||
      cats.some((c) => c.air > 0.5 && !((!DESK || set.mode === 'work') && c === cats[me] && typing && !hold)));
    if (full !== shown) { shown = full; $('over').hidden = $('under').hidden = !full; }
    if (full) for (const c of [over, under2d]) {
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, c.canvas.width, c.canvas.height);
      c.setTransform(k * d, 0, 0, k * d, ox * d, oy * d);
    }
    puffs.floor(under2d, dt);
    goalShow += ((match() ? 1 : 0) - goalShow) * (1 - exp(-dt / 0.2));
    if (goalShow > 0.01) T.rink(under2d, world.field, goalShow);
    const pulling = w.rope && w.rope.tug;
    if (pulling) lastTug = w.rope;
    gauge += ((pulling ? 1 : 0) - gauge) * (1 - exp(-dt / (pulling ? 0.12 : 0.25)));
    if (lastTug && lastTug.c) T.gauge(under2d, lastTug, knot, clock, gauge);
    Sound.quiet = set.mode === 'work' || gone || set.dnd;
    if (DESK && typing && performance.now() - typedAt > 3000) typing = false;
    touching(dt);
    comeBack(dt);
    stepPush(dt);
    stepAim(dt);
    steer(dt);
    stepHand(dt);
    for (const c of cats) drawCat(c, dt, frameNow);
    collide(dt);
    tell();

    if (w.rope && w.rope.id !== ropeId) { ropeId = w.rope.id; rope = T.rope(w.rope.x, w.rope.top); }
    if (!w.rope && rope && !(fetch && fetch.rope === rope)) rope = null;
    if (rope) {
      const pins = [null, null];
      const ten = w.rope ? w.rope.ten : 0;
      if (w.rope) for (const i of [0, 1]) if (w.rope.hold[i] >= 0) pins[w.rope.hold[i]] = cats[i].mouth;
      if (fetch && fetch.got) pins[1] = cats[you()].mouth;
      rope.update(dt, pins);
      twang = max(0, twang - dt / 0.5);
      knot = rope.draw(g, ten, pins.map(Boolean), fetch ? fetch.k : 1, twang * ten, w.rope && w.rope.tug && w.rope.c ? w.rope.c[0] + w.rope.shift * (w.rope.b[1][0] > w.rope.b[0][0] ? 1 : -1) : null);
    }
    if (w.ball) {
      const b = w.ball;
      const q = shownBall && shownBall.id === b.id ? shownBall : (shownBall = { id: b.id, x: b.x, y: b.y, rot: 0, sq: 1, vy: 0 });
      const e = host ? 1 : 1 - exp(-dt / 0.03);
      q.x += (b.x - q.x) * e;
      q.y += (b.y - q.y) * e;
      q.rot += (b.a - q.rot) * e;
      if (q.vy > 260 && b.vy < 0 && !b.gone) q.sq = max(0.62, 1 - q.vy / 2400);
      q.vy = b.vy;
      q.sq += (1 + clamp(abs(b.vy) / 1500, 0, 1) * 0.1 - q.sq) * (1 - exp(-dt / 0.07));
      if ($('letter').hidden) T.paper(g, q.x, q.y, q.rot, q.sq);
    } else if (fetch && fetch.kind === 'paper') {
      const m = cats[you()].mouth;
      T.paper(g, fetch.got ? m[0] : fetch.x, fetch.got ? m[1] : fetch.y, 0, 1, max(0.05, fetch.k * 0.8));
    } else shownBall = null;
    drawYarn(dt, g);
    for (const i of [0, 1]) pop[i] = max(0, pop[i] - dt / 0.6);
    if (goalShow > 0.01) T.goals(g, world.field, goalShow, dt, w.score || [0, 0], clock, pop);

    drape(dt, g);
    puffs.draw(g, dt);
    showTags();
    for (const [el, q] of speech) if (clock > q.until) hush(el);
    for (const id of ['say', 'mine']) {
      const q = talk[id];
      const slot = speech.has($(id)) ? speech.get($(id)).slot : q.slot === undefined ? me : q.slot;
      q.slot = slot;
      const [x, y] = crown(slot);
      const hw = q.b.size.w / 2 + 12;
      const box = wish.open === 'set' ? panel : null;
      let bx = min(max(x + 16, hw), innerWidth - hw);
      const by = max(q.b.size.h / 2 + 8, y - 34 - q.b.size.h / 2);
      if (box && abs(bx - box.at.x) < hw + box.size.w / 2 && abs(by - box.at.y) < (q.b.size.h + box.size.h) / 2 + 6) {
        const w2 = box.size.w / 2 + hw + 4;
        bx = box.at.x + w2 + hw < innerWidth ? box.at.x + w2 : box.at.x - w2;
      }
      q.b.update(dt, bx, by);
      q.dots.update(dt, x + 2, y - 4, q.b.at.x - 6, q.b.at.y + q.b.size.h / 2 + 5);
    }
    const up = wish.flip > 0;
    const [mx, my] = wish.at;
    const [hx, hy] = up ? crown(wish.who) : toPage(cats[wish.who].motion.body.x, cats[wish.who].motion.body.y + 10);
    lead.update(dt, hx, hy + (up ? -4 : 4), wish.open === 'menu' ? hx + (mx - hx) * 0.5 : mx, my + (up ? -1 : 1) * (wish.open === 'write' ? 44 : wish.open === 'set' ? 30 : wish.open === 'where' ? 42 : 76));
    for (const q of picks.own) {
      if (!q.b.open && q.b.look.k < 0.01) continue;
      const want = q.b.open && !q.el.disabled && (q.el.matches(':hover') || q.el === document.activeElement && q.el.matches(':focus-visible')) ? 1 : 0;
      q.hot += (want - q.hot) * (1 - exp(-dt / 0.07));
      q.b.update(dt, mx + q.dx, my + (up ? q.dy : -q.dy), 1 + q.hot * 0.17);
      if (!q.b.open) continue;
      q.g.setTransform(1, 0, 0, 1, 0, 0);
      q.g.clearRect(0, 0, 76 * q.d, 76 * q.d);
      q.g.setTransform(1.08 * q.d, 0, 0, 1.08 * q.d, 38 * q.d, 38 * q.d);
      q.icon(q.g, clock, q.hot);
    }
    const halfW = sheetOfPaper.size.w / 2 + 14;
    sheetOfPaper.update(dt, min(max(mx, halfW), innerWidth - halfW), my + (up ? -82 : 82));
    if (nowStrip.open || nowStrip.look.k > 0.01) nowStrip.update(dt, mx, my + (up ? -198 - nowStrip.size.h / 2 : 198 + nowStrip.size.h / 2));
    const ph = panel.size.h / 2;
    const pw = panel.size.w / 2;
    panel.update(dt, min(max(mx, pw + 16), innerWidth - pw - 16), min(max(my + (up ? -38 - ph : 38 + ph), ph + 14), innerHeight - ph - BAR - 12));
    if (wish.open === 'set' && !$('tab-cat').hidden) { drawFace(); refreshPerf(); }
    if (wish.open === 'set' && !$('tab-look').hidden) pumpLookThumbs();
    if (!paintSession && wish.open === 'set' && !$('tab-look').hidden) { try { drawLookPreview(); } catch {} }
    if (strip.open || strip.look.k > 0.01) strip.update(dt, mx, my + (up ? -72 : 72));
    const tug = w.rope && w.rope.tug ? w.rope : null;
    if (tug && !speech.has($('mine'))) {
      if (!did.shake && tug.age > 0.8 && tug.age < 5) say($('mine'), me, '晃鼠标，使劲！', 2.2);
      else if (!did.heave && tug.age > 3.5) say($('mine'), me, '先松一下，再猛拽！', 2.4);
    }
    if (ready && clock > hintAt && hints < 3 && !wish.open && !w.rope && !w.ball && !cats[me].cover && !cats[you()].cover) {
      hintAt = clock + 6 + hints++ * 5;
      let known = true;
      try { known = !!localStorage.getItem('duo-cats.knows'); } catch {}
      if (!known) say($('mine'), me, DESK ? '鼠标挪到我身上，点右键' : '点一下右键', DESK ? 4.4 : 3.2);
    }
    status();
    const may = set.screens && !wish.open && !paintSession && !hold && !hand && !w.rope;
    if (may !== roams) { roams = may; desk('roam', { on: may }); }
    sense();
    if (DESK && !greeted && ready && clock > 1.2) {
      greeted = true;
      let known = true;
      try { known = !!localStorage.getItem('duo-cats.knows'); } catch {}
      if (!known) openSettings('pair');
    }
  }

  let last = 0;
  let hintAt = 2;
  let hints = 0;
  let greeted = false;
  const test = window.duo = { pushes, shift, pointer, cursor: () => cursorCtl, middleFeedback, lieInWait, letFly, giveUp, pounced, prowling, get aim() { return aim; }, get landing() { return landing; }, ask, request, wheel: queueWheel, flushWheel: pumpWheel, setMove, volumeChanged, get post() { return post; }, frame, world, cats, input, paused: false, get me() { return me; }, get host() { return host; }, get peer() { return peer; }, get rope() { return rope; }, get hold() { return hold; }, openMenu, openPlace, openSettings, dress, get bot() { return bot; }, get dangle() { return dangle; }, net, cloths, trip, far, sync, get led() { return led; }, live, get kept() { return keptAs; }, get peerState() { return [peerState, peerMode]; }, picks, set, hear, wish, get petting() { return petting; }, get level() { return level; }, receiveNet: (m) => onNet(m), appearance: { store: lookStore, sync: lookSync, get peerLook() { return peerLook ? { ...peerLook } : null; }, get target() { return lookSide(); }, get slot() { return lookSide() === 'me' ? 'custom-me' : 'custom-mate'; }, get filter() { return lookFilter; }, get thumbs() { return { instance: lookThumbs.instances, mode: lookThumbs.mode, generated: lookThumbs.generated, pending: lookThumbs.queue.length, failed: lookThumbs.failed, cached: lookThumbs.cache.size, error: lookThumbs.lastError }; } }, paint: { get isOpen() { return !!paintSession; }, get side() { return paintSession ? paintSession.side : null; }, open: openPaintEditor } };
  let lastRafAt = 0;
  let upkeepAt = 0;
  function loop(now) {
    requestAnimationFrame(loop);
    const rawGap = lastRafAt ? now - lastRafAt : 1000 / 60;
    lastRafAt = now;
    const invisible = !!document.hidden || gone;
    const calm = !shown && !wish.open && !speech.size && performance.now() - max(lastInput, theirsAt) > 1500;
    const sched = Perf.beginLogic(now, invisible, calm);
    if (!invisible && sched.run && !test.paused) {
      const dt = !last || sched.resume ? 1 / 60 : clamp((now - last) / 1000, 0.001, 0.05);
      last = tick = now;
      inLoop = true;
      try { frame(dt); } finally { inLoop = false; }
    } else if (test.paused || sched.hidden) {
      if (test.paused) last = tick = now;
      if (sched.hidden) last = 0;
    }
    // Automatic drawing-quality control observes the browser's rAF cadence,
    // independently of the active mode's logic/draw budget.
    if (!invisible && !calm && rawGap < 1500) pace(rawGap);
    if (invisible && now >= upkeepAt) {
      upkeepAt = now + 250;
      if (cursorCtl) try { cursorCtl.sync(); } catch {}
      pumpWheel(performance.now());
    }
  }
  let slow = 0;
  let mean = 16;
  let stepState = null;
  let notBefore = 0;
  let finerAt = 0;
  let wait = 60;
  function pace(gap) {
    mean += (gap - mean) * 0.12;
    if (stepState) {
      stepState.t += gap;
      if (stepState.t < 2500) return;
      const { from, was } = stepState;
      stepState = null;
      slow = 0;
      if (level > from && mean > was * 0.85) { level = from; notBefore = clock + 600; }
      else if (level < from) { if (mean > 27 && mean > was * 1.15) { level = from; wait = min(1800, wait * 2); } else wait = 60; }
      finerAt = clock + wait;
      return;
    }
    slow = gap > 27 ? slow + gap : max(0, slow - 60);
    const to = slow > 1500 && level < POINTS.length - 1 && clock > notBefore ? level + 1 : level > 0 && clock > finerAt ? level - 1 : level;
    if (to !== level) { stepState = { from: level, was: mean, t: 0 }; level = to; }
  }
  Sound.volume = set.sound;
  dress();
  showSettings();
  renderLookPresets();
  syncLookEditor();
  Perf.attach({ set, test, petCount: 2, onModeChange(mode) {
    $('perf-mode').value = mode;
    keep();
  } });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) Perf.beginLogic(performance.now(), true);
  });
  requestAnimationFrame(loop);
})();
