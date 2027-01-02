(function () {
  'use strict';
  const ABC = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const PORT = 5270;
  const OWN = 'duo-cats.secret';
  const PAIR = 'duo-cats.pair';
  const store = {
    get(k) { try { return localStorage.getItem(k) || ''; } catch { return ''; } },
    set(k, v) { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); return true; } catch { return false; } },
  };
  const safeParse = (raw, fallback) => {
    try {
      const v = JSON.parse(raw);
      return v && typeof v === 'object' ? v : fallback;
    } catch {
      return fallback;
    }
  };
  const rand = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('');
  const roomOf = (secret) => 'p' + secret.toString(36).padStart(4, '0');
  const secretOf = (room) => (/^p[0-9a-z]{4}$/.test(room) ? parseInt(room.slice(1), 36) : -1);

  const KINDS = [
    [/^192\.168\.(\d+)\.(\d+)$/, (a, b) => a * 256 + b, (v) => `192.168.${v >> 8 & 255}.${v & 255}`],
    [/^10\.(\d+)\.(\d+)\.(\d+)$/, (a, b, c) => a * 65536 + b * 256 + c, (v) => `10.${v >> 16 & 255}.${v >> 8 & 255}.${v & 255}`],
    [/^100\.(\d+)\.(\d+)\.(\d+)$/, (a, b, c) => (a - 64) * 65536 + b * 256 + c, (v) => `100.${64 + (v >> 16 & 63)}.${v >> 8 & 255}.${v & 255}`],
    [/^172\.(\d+)\.(\d+)\.(\d+)$/, (a, b, c) => (a - 16) * 65536 + b * 256 + c, (v) => `172.${16 + (v >> 16 & 15)}.${v >> 8 & 255}.${v & 255}`],
  ];
  function encode(ip, port, secret) {
    const kind = KINDS.findIndex(([re]) => re.test(ip));
    if (kind < 0 || secret < 0) return '';
    const [re, pack] = KINDS[kind];
    const addr = pack(...ip.match(re).slice(1).map(Number));
    let v = kind * 2 ** 43 + addr * 2 ** 19 + secret;
    let s = '';
    for (let i = 0; i < 9; i++) { s = ABC[v % 32] + s; v = Math.floor(v / 32); }
    return s.replace(/(...)(...)(...)/, '$1 $2 $3') + (port === PORT ? '' : ':' + port);
  }
  function decode(text) {
    const m = String(text).toUpperCase().replace(/[\s·-]/g, '').match(/^([2-9A-Z]{9})(?::(\d{2,5}))?$/);
    if (!m || [...m[1]].some((c) => !ABC.includes(c))) return null;
    let v = 0;
    for (const c of m[1]) v = v * 32 + ABC.indexOf(c);
    const secret = v % 2 ** 19;
    const addr = Math.floor(v / 2 ** 19) % 2 ** 24;
    const kind = Math.floor(v / 2 ** 43);
    if (!KINDS[kind]) return null;
    const port = +m[2] || PORT;
    if (port < 1 || port > 65535) return null;
    return { ip: KINDS[kind][2](addr), port, room: roomOf(secret) };
  }

  function direct(on) {
    const { invoke, Channel } = window.__TAURI__.core;
    const CODE = 'duo-cats.code';
    const FAR = 'duo-cats.far';
    const MET = 'duo-cats.met';
    const MAIL = 'duo-cats.outbox';
    const CONTACT = 'duo-cats.contact';
    const FRIEND = 'duo-cats.friend';
    const clean = (t) => String(t).toUpperCase().replace(/[^0-9A-Z]/g, '');
    const show = (c) => c.replace(/(.{4})(?=.)/g, '$1 ');
    const check = (t) => ABC[[...t].reduce((v, c, i) => (v * 7 + ABC.indexOf(c) + i) % 32, 11)];
    const valid = (t) => t.length === 12 && [...t].every((c) => ABC.includes(c)) && check(t.slice(0, 11)) === t[11];
    const fresh = () => {
      const t = Array.from(crypto.getRandomValues(new Uint8Array(11)), (b) => ABC[b % 32]).join('');
      return t + check(t);
    };
    const ROADS = { direct: '直连', near: '同一网络直连', tail: '走 Tailscale', side: '走虚拟局域网', relay: '经中继转发' };
    let code = store.get(CODE);
    let far = store.get(FAR);
    let up = false;
    let slot = 0;
    let turn = 0;
    let line = null;
    let online = null;
    let trouble = '';
    let tries = 0;
    const peerId = (id) => typeof id === 'string' && id.length > 0 && id.length <= 128 ? id : '';
    const isMail = (q) => q && ['paper', 'cloth', 'blanket'].includes(q.kind);
    const validId = (id) => typeof id === 'string' && /^[a-z0-9]{24}$/.test(id);
    // Never infer an addressee from the current pairing code for v0.1.0 drafts.
    const old = store.get('duo-cats.mail');
    if (old && !store.get('duo-cats.unassigned') && store.set('duo-cats.unassigned', old)) store.set('duo-cats.mail', '');
    let contact = peerId(store.get(CONTACT));
    const saved = safeParse(store.get(MAIL), []);
    let pending = Array.isArray(saved) ? saved.filter(q => contact && isMail(q) && q.to === contact && validId(q.id) &&
      typeof q.text === 'string' && q.text.length <= 80 && Number.isFinite(q.at)).slice(0, 8) : [];
    let session = 0, retry = null, restart = null, active = '', capable = null, sending = '', unconfirmed = 0;
    let lookTail = Promise.resolve();
    const seen = new Set();
    function resetContact() {
      contact = ''; pending = []; seen.clear(); unconfirmed = 0;
      for (const k of [CONTACT, MAIL, FRIEND, MET]) store.set(k, '');
    }
    if (!valid(code)) { resetContact(); store.set(CODE, code = fresh()); }
    if (!valid(far)) far = '';
    const alone = (resetPeer = false) => on({ t: 'hello', slot: 0, host: 0, peer: false, met: !!contact || !!store.get(MET), resetPeer, mail: [] });
    function disconnected() {
      ++session;
      lookTail = Promise.resolve();
      clearTimeout(retry); clearTimeout(restart);
      sending = ''; active = ''; capable = null; up = false; line = null;
    }
    // The native sender checks this authenticated peer again under its link lock.
    const say = (m) => invoke('say', { peerId: active, text: JSON.stringify(m) });
    function save(rows) {
      return store.set(MAIL, rows.length ? JSON.stringify(rows) : '');
    }
    function finish(id) {
      if (!up || !id || id !== sending || pending[0]?.id !== id || pending[0].to !== active) return;
      clearTimeout(retry); sending = ''; pending.shift(); save(pending);
      on({ t: 'info' });
      flush();
    }
    function flush() {
      const q = pending[0];
      if (!q || !up || sending || active !== q.to || capable === null) return;
      const link = session;
      sending = q.id;
      const later = { t: 'later', kind: q.kind, text: q.text, at: q.at };
      if (capable) later.id = q.id;
      const retryLater = () => {
        if (link !== session || sending !== q.id) return;
        retry = setTimeout(() => {
          if (link === session && sending === q.id) { sending = ''; flush(); }
        }, 5000);
      };
      say(later).then(() => {
        if (link !== session || sending !== q.id) return;
        if (capable) retryLater();
        else { ++unconfirmed; finish(q.id); } // Old peers cannot ack or deduplicate retries.
      }, retryLater);
    }
    function enqueue(m) {
      if (!contact || !isMail(m) || pending.length >= 8) return false;
      const text = m.kind === 'paper' ? String(m.text || '').slice(0, 80) : '';
      const rows = [...pending, { to: contact, id: rand(24), kind: m.kind, text, at: Date.now() }];
      if (store.get(CONTACT) !== contact || !save(rows)) return false;
      pending = rows; on({ t: 'info' }); flush(); return true;
    }
    function receive(m) {
      if (!up) return;
      if (m.t === 'view' && capable === null) {
        // Both original clients send a reliable view at the start of every session.
        capable = m.mailAck === 1;
        flush();
      }
      if (m.t === 'mailAck') {
        if (capable && validId(m.id)) finish(m.id);
        return;
      }
      if (m.t === 'later') {
        if (!isMail(m)) return;
        if (m.id === undefined) { on(m); return; } // v0.1.0 has no receipt IDs.
        if (!validId(m.id)) return;
        if (!seen.has(m.id)) {
          if (on(m) !== true) return; // Full or invalid inbox. Wait for retry.
          seen.add(m.id);
          if (seen.size > 64) seen.delete(seen.values().next().value);
        }
        say({ t: 'mailAck', id: m.id }).catch(() => {});
        return;
      }
      // Connection lifecycle and approvals are local native events only.
      if (['hello', 'join', 'leave', 'lost', 'stranger', 'full', 'nocode', 'slow', 'file', 'info', 'moved'].includes(m.t)) return;
      on(m);
    }
    function open(resetPeer = false) {
      const mine = ++turn;
      const page = new Channel();
      disconnected(); online = null; slot = 0; trouble = ''; tries = 0;
      page.onmessage = (raw) => {
        if (mine !== turn || typeof raw !== 'string' || raw.length < 2) return;
        const m = safeParse(raw.slice(1), null);
        if (!m || Array.isArray(m)) return;
        if (raw[0] === 'm') { receive(m); return; }
        if (raw[0] !== 'n') return;
        if (m.up) {
          const who = peerId(m.peerId);
          if (!who) return;
          disconnected();
          if (contact && contact !== who) { resetContact(); slot = 0; alone(true); }
          contact = active = who;
          store.set(CONTACT, who); store.set(FRIEND, who);
          up = true; trouble = ''; tries = 0; store.set(MET, '1');
          if (m.role === 'guest') { slot = 1; on({ t: 'hello', slot: 1, host: 0, peer: true, met: true, mail: [] }); }
          else { if (slot) { slot = 0; alone(); } on({ t: 'join', host: 0 }); }
        } else if (m.up === false) { disconnected(); on({ t: 'leave' }); }
        else if (m.ms !== undefined && up) line = { by: ROADS[m.by] ? m.by : 'relay', ms: Math.max(0, Math.min(9999, Number(m.ms) || 0)) };
        else if (m.online !== undefined) online = !!m.online;
        else if (m.friend) return; // Commit only on authenticated up, for both roles.
        else if (m.stranger) { on({ t: 'stranger', id: String(m.stranger).slice(0, 128) }); return; }
        else if (m.moved) { on({ t: 'leave' }); open(); return; }
        else if (m.old) trouble = '对方的版本和这边不一样，两边都要换成同一版';
        else if (m.asked) trouble = '对方那边在问是不是你，等对方点“让进来”';
        else if (m.nobody || m.missed) {
          tries++;
          trouble = (m.nobody ? '还没找到对方，对方的双猫开着吗？' : '还没接通，正在接着试。') + (tries > 4 ? '试了好几次了：请对方也填一下你的码，有的网络只有一边能拨通' : '');
        }
        else if (m.full && !up) { on({ t: 'full', far: true }); return; }
        on({ t: 'info' });
      };
      invoke('go', { code, far: far || null, friend: store.get(FRIEND) || null, page }).catch(() => {
        if (mine !== turn || up) return;
        online = false;
        on({ t: 'info' });
        restart = setTimeout(() => { if (mine === turn && !up) open(); }, 5000);
      });
      alone(resetPeer);
    }
    const net = {
      app: true,
      letters: 12,
      group: 4,
      nets: [],
      get far() { return far ? show(far) : ''; },
      get pending() { return pending.length; },
      get line() {
        const path = up ? (line ? `${ROADS[line.by]}，来回 ${line.ms} 毫秒` : '') : trouble || (online === false ? '暂时连不上配对服务，正在重试' : '');
        return [path, pending.length && `待发送或待确认 ${pending.length} 条`, unconfirmed && `旧版不支持回执，${unconfirmed} 条未确认`].filter(Boolean).join(' · ');
      },
      get state() { return { up, online, road: up && line ? line.by : '', ms: up && line ? line.ms : 0, trouble, dialing: !!far }; },
      get hint() { return up && line && line.by === 'relay' ? '。想快些：一边换个网络，或两边都装 Tailscale' : ''; },
      welcome(id) {
        if (!peerId(id)) return;
        const changed = id !== contact;
        if (changed) { resetContact(); far = ''; store.set(FAR, ''); }
        store.set(FRIEND, id); open(changed);
      },
      code: () => show(code),
      link: () => '',
      join(text) {
        const t = clean(text);
        if (t.length !== 12) return '码不对，是十二位字母和数字';
        if (!valid(t)) return '有一位抄错了，再对一遍';
        if (t === code) return '这是你自己的码，要填对方的';
        const changed = far !== t;
        if (changed) resetContact();
        far = t; store.set(FAR, far); open(changed);
        return '';
      },
      leave() { resetContact(); far = ''; store.set(FAR, ''); open(true); },
      renew() { store.set(CODE, code = fresh()); net.leave(); return true; },
      send(m) {
        if (m?.t === 'mail' || m?.t === 'later') return enqueue(m);
        if (!up) return false;
        // Only appearance updates depend on the preceding look reaching the native outbox.
        if (m.t === 'look' || m.t === 'coatPaint' || m.t === 'coatPaintChunk') {
          const link = session, args = { peerId: active, text: JSON.stringify(m) };
          lookTail = lookTail.then(() => {
            if (link === session && up) return invoke('say', args);
          }).catch(() => {});
          return true;
        }
        say(m.t === 'view' ? { ...m, mailAck: 1 } : m).catch(() => {});
        return true;
      },
    };
    setTimeout(() => { if (!turn) open(); }, 0);
    return net;
  }

  function connect(on) {
    if (window.__TAURI__) return direct(on);
    const linked = new URL(location.href).searchParams.get('room') || '';
    let secret = parseInt(store.get(OWN), 10);
    const fresh = () => { secret = crypto.getRandomValues(new Uint32Array(1))[0] % 2 ** 19; store.set(OWN, String(secret)); };
    if (!(secret >= 0 && secret < 2 ** 19)) fresh();
    let id = store.get('duo-cats.id');
    if (!id || !/^[a-z0-9]{8,40}$/.test(id)) store.set('duo-cats.id', id = rand(16));
    let sock = null;
    let turn = 0;
    let info = { port: +location.port || PORT, nets: [] };
    const here = () => (/^[a-z0-9]{4,16}$/.test(linked) ? linked : roomOf(secret));
    let there = linked ? null : decode(store.get(PAIR));
    // WebSocket has no drain event. Keep only the latest complete appearance update.
    const looks = [];
    let drainTimer = null;
    function discardLooks() {
      clearTimeout(drainTimer);
      drainTimer = null;
      looks.length = 0;
    }
    function drainLooks() {
      if (!sock || sock.readyState !== 1) return discardLooks();
      while (looks.length && sock.bufferedAmount < 65536) sock.send(looks.shift());
      if (looks.length && drainTimer === null) {
        drainTimer = setTimeout(() => { drainTimer = null; drainLooks(); }, 16);
      }
    }

    function open() {
      discardLooks();
      const mine = ++turn;
      const far = there;
      if (sock) { sock.onclose = sock.onmessage = null; sock.close(); }
      const host = far ? `${far.ip}:${far.port}` : location.host;
      try { sock = new WebSocket(`${!far && location.protocol === 'https:' ? 'wss' : 'ws'}://${host}/ws?room=${far ? far.room : here()}&id=${id}${far ? '&pair=1' : ''}`); }
      catch { return retry(); }
      let stop = false;
      function retry() { if (mine === turn) setTimeout(() => { if (mine === turn) open(); }, far ? 2500 : 1200); }
      sock.onmessage = (e) => {
        if (mine !== turn || typeof e.data !== 'string') return;
        const m = safeParse(e.data, null);
        if (!m || Array.isArray(m) || typeof m.t !== 'string') return;
        if (['hello', 'join', 'leave', 'lost', 'full', 'nocode', 'slow'].includes(m.t)) discardLooks();
        if (m.t === 'twice') id = id.length > 16 ? id : id + 'b';
        else if (['full', 'nocode', 'slow'].includes(m.t)) {
          stop = true;
          if (far) { there = null; store.set(PAIR, ''); on({ ...m, far: true }); open(); }
          else on(m);
        } else on(m);
      };
      sock.onclose = () => { if (mine !== turn || stop) return; discardLooks(); on({ t: 'lost', far: !!far }); retry(); };
    }
    if (location.protocol === 'file:') on({ t: 'file' });
    else {
      open();
      window.fetch('/info').then((r) => (r.ok ? r.json() : null)).then((q) => {
        if (q && Array.isArray(q.nets)) { info = { port: Number(q.port) || PORT, nets: q.nets.filter((n) => n && typeof n.ip === 'string' && typeof n.name === 'string') }; on({ t: 'info' }); }
      }).catch(() => {});
    }
    return {
      app: false,
      letters: 9,
      group: 3,
      line: '',
      welcome() {},
      get nets() { return info.nets; },
      get far() { return there ? encode(there.ip, there.port, secretOf(there.room)) : ''; },
      code: (ip) => encode(ip, info.port, secretOf(here())),
      link: (ip) => `http://${ip}:${info.port}/?room=${here()}`,
      join(text) {
        const q = decode(text);
        if (!q) return '码不对，是九位字母和数字';
        if (q.room === here() && info.nets.some((n) => n.ip === q.ip)) return '这是你自己的码，要填 TA 的';
        there = q; store.set(PAIR, encode(q.ip, q.port, secretOf(q.room))); open();
        return '';
      },
      leave() { there = null; store.set(PAIR, ''); open(); },
      renew() { if (linked) return false; fresh(); there = null; store.set(PAIR, ''); open(); return true; },
      send(m) {
        if (!sock || sock.readyState !== 1) return false;
        if (m.t === 'look' || m.t === 'coatPaint' || m.t === 'coatPaintChunk') {
          if (m.t === 'look') discardLooks();
          looks.push(JSON.stringify(m));
          if (drainTimer === null) drainLooks();
          return true;
        }
        if (sock.bufferedAmount >= 65536) return false;
        sock.send(JSON.stringify(m));
        return true;
      },
    };
  }
  window.Net = { connect, encode, decode };
})();
