(function () {
  'use strict';
  const ABC = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const PORT = 5270;
  const OWN = 'duo-cats.secret';
  const PAIR = 'duo-cats.pair';
  const store = {
    get(k) { try { return localStorage.getItem(k) || ''; } catch { return ''; } },
    set(k, v) { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch {} },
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
    const MAIL = 'duo-cats.mail';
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
    if (!valid(code)) store.set(CODE, code = fresh());
    if (!valid(far)) far = '';
    const alone = () => on({ t: 'hello', slot: 0, host: 0, peer: false, met: !!far || !!store.get(MET), mail: [] });
    function open() {
      const mine = ++turn;
      const page = new Channel();
      up = false; line = null; online = null; slot = 0; trouble = '';
      page.onmessage = (raw) => {
        if (mine !== turn || typeof raw !== 'string' || raw.length < 2) return;
        const m = safeParse(raw.slice(1), null);
        if (!m || Array.isArray(m)) return;
        if (raw[0] === 'm') { on(m); return; }
        if (m.up) {
          up = true; trouble = ''; store.set(MET, '1');
          if (m.role === 'guest') { slot = 1; on({ t: 'hello', slot: 1, host: 0, peer: true, met: true, mail: [] }); }
          else { if (slot) { slot = 0; alone(); } on({ t: 'join', host: 0 }); }
          const queued = safeParse(store.get(MAIL) || '[]', []);
          if (Array.isArray(queued)) {
            for (const q of queued) {
              if (q && (q.kind === 'paper' || q.kind === 'cloth' || q.kind === 'blanket')) net.send({ t: 'later', kind: q.kind, text: q.kind === 'paper' ? String(q.text || '').slice(0, 80) : '', at: Number(q.at) || Date.now() });
            }
          }
          store.set(MAIL, '');
        } else if (m.up === false) { up = false; line = null; on({ t: 'leave' }); }
        else if (m.ms !== undefined) line = { by: ROADS[m.by] ? m.by : 'relay', ms: Math.max(0, Math.min(9999, Number(m.ms) || 0)) };
        else if (m.online !== undefined) online = !!m.online;
        else if (m.friend) { store.set(FRIEND, String(m.friend).slice(0, 128)); return; }
        else if (m.stranger) { on({ t: 'stranger', id: String(m.stranger).slice(0, 128) }); return; }
        else if (m.moved) { on({ t: 'leave' }); open(); return; }
        else if (m.old) trouble = '对方的版本和这边不一样，两边都要换成同一版';
        else if (m.asked) trouble = '对方那边在问是不是你，等对方点“让进来”';
        else if (m.missed) { if (trouble) trouble = ''; }
        else if (m.full) { net.leave(); on({ t: 'full', far: true }); return; }
        on({ t: 'info' });
      };
      invoke('go', { code, far: far || null, friend: store.get(FRIEND) || null, page }).catch((e) => {
        online = false;
        on({ t: 'info' });
        console.error(e);
        setTimeout(() => { if (mine === turn) open(); }, 5000);
      });
      alone();
    }
    const net = {
      app: true,
      letters: 12,
      group: 4,
      nets: [],
      get far() { return far ? show(far) : ''; },
      get line() { return up && line ? `${ROADS[line.by]}，来回 ${line.ms} 毫秒` : trouble || (online === false ? '上不了网，检查一下网络' : ''); },
      get hint() { return up && line && line.by === 'relay' ? '。想快些：一边换个网络，或两边都装 Tailscale' : ''; },
      welcome(id) { store.set(FRIEND, String(id).slice(0, 128)); open(); },
      code: () => show(code),
      link: () => '',
      join(text) {
        const t = clean(text);
        if (t.length !== 12) return '码不对，是十二位字母和数字';
        if (!valid(t)) return '有一位抄错了，再对一遍';
        if (t === code) return '这是你自己的码，要填对方的';
        far = t; store.set(FAR, far); open();
        return '';
      },
      leave() { far = ''; for (const k of [FAR, MET, FRIEND]) store.set(k, ''); open(); },
      renew() { store.set(CODE, code = fresh()); far = ''; for (const k of [FAR, MET, FRIEND]) store.set(k, ''); open(); return true; },
      send(m) {
        if (up) invoke('say', { text: JSON.stringify(m) });
        else if (m && m.t === 'mail' && (m.kind === 'paper' || m.kind === 'cloth' || m.kind === 'blanket')) {
          const prev = safeParse(store.get(MAIL) || '[]', []);
          const next = Array.isArray(prev) ? prev : [];
          next.push({ kind: m.kind, text: m.kind === 'paper' ? String(m.text || '').slice(0, 80) : '', at: Date.now() });
          store.set(MAIL, JSON.stringify(next.slice(-8)));
        }
      },
    };
    setTimeout(open, 0);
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

    function open() {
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
        if (m.t === 'twice') id = id.length > 16 ? id : id + 'b';
        else if (['full', 'nocode', 'slow'].includes(m.t)) {
          stop = true;
          if (far) { there = null; store.set(PAIR, ''); on({ ...m, far: true }); open(); }
          else on(m);
        } else on(m);
      };
      sock.onclose = () => { if (mine !== turn || stop) return; on({ t: 'lost', far: !!far }); retry(); };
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
        if (!sock || sock.readyState !== 1 || sock.bufferedAmount >= 65536) return false;
        sock.send(JSON.stringify(m));
        return true;
      },
    };
  }
  window.Net = { connect, encode, decode };
})();
