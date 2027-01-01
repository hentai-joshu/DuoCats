'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const NEW_SOURCE = fs.readFileSync(path.join(ROOT, 'src', 'net.js'), 'utf8');
const OLD_SOURCE = fs.readFileSync(path.join(__dirname, 'fixtures', 'net-v0.1.0.js'), 'utf8');
const ABC = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function makeCode(prefix = '23456789ABC') {
  const base = [...prefix].slice(0, 11).join('');
  const check = ABC[[...base].reduce((value, char, index) => (value * 7 + ABC.indexOf(char) + index) % 32, 11)];
  return base + check;
}

const OWN_CODE = makeCode();

async function drain() {
  for (let i = 0; i < 40; i++) await Promise.resolve();
}

function createClock() {
  let now = 1_700_000_000_000;
  let nextId = 0;
  const jobs = new Map();
  return {
    now: () => now,
    setTimeout(fn, delay, ...args) {
      const id = ++nextId;
      const wait = Math.max(0, Number(delay) || 0);
      jobs.set(id, { id, at: now + wait, fn, args });
      return id;
    },
    clearTimeout(id) {
      jobs.delete(id);
    },
    async advance(ms) {
      const target = now + Math.max(0, Number(ms) || 0);
      for (;;) {
        let next = null;
        for (const job of jobs.values()) {
          if (job.at <= target && (!next || job.at < next.at || (job.at === next.at && job.id < next.id))) next = job;
        }
        if (!next) break;
        jobs.delete(next.id);
        now = Math.max(now, next.at);
        next.fn(...next.args);
        await drain();
      }
      now = target;
      await drain();
    },
    async flush() {
      await drain();
    },
    pending() {
      return [...jobs.values()].map((job) => ({ id: job.id, wait: job.at - now })).sort((a, b) => a.wait - b.wait);
    },
  };
}

function createStorage(initial) {
  const data = new Map(Object.entries(initial || {}).map(([key, value]) => [String(key), String(value)]));
  let failNextWrite = false;
  let failWrites = false;
  return {
    getItem(key) {
      return data.has(String(key)) ? data.get(String(key)) : null;
    },
    setItem(key, value) {
      if (failWrites || failNextWrite) {
        failNextWrite = false;
        throw new Error('storage quota exceeded');
      }
      data.set(String(key), String(value));
    },
    removeItem(key) {
      data.delete(String(key));
    },
    failNextWrite() {
      failNextWrite = true;
    },
    setWritesFail(value) {
      failWrites = !!value;
    },
  };
}

class FakeChannel {
  constructor() {
    this.onmessage = null;
  }

  emit(raw) {
    if (typeof this.onmessage === 'function') this.onmessage(raw);
  }
}

class Node {
  constructor(world, { id, kind = 'new', source = NEW_SOURCE, seed = 1, storage = {} }) {
    this.world = world;
    this.id = id;
    this.kind = kind;
    this.seed = seed >>> 0 || 1;
    this.storage = createStorage(storage);
    this.events = [];
    this.sayLog = [];
    this.goLog = [];
    this.page = null;
    this.oldPages = [];
    this.peer = null;
    this.activePeer = '';
    this.connected = false;
    this.goFailures = 0;
    this.sayHandler = null;
    this.accept = null;
    this.load(source);
  }

  load(source) {
    const clock = this.world.clock;
    const seed = { value: this.seed };
    class FakeDate extends Date {
      constructor(...args) {
        if (args.length === 0) super(clock.now());
        else super(...args);
      }
      static now() {
        return clock.now();
      }
    }
    const crypto = {
      getRandomValues(array) {
        for (let i = 0; i < array.length; i++) {
          seed.value = (Math.imul(seed.value, 1664525) + 1013904223) >>> 0;
          array[i] = seed.value & 0xff;
        }
        return array;
      },
    };
    const windowObject = {
      __TAURI__: {
        core: {
          Channel: FakeChannel,
          invoke: (command, args) => this.invoke(command, args),
        },
      },
    };
    const sandbox = {
      console,
      crypto,
      localStorage: this.storage,
      setTimeout: (...args) => clock.setTimeout(...args),
      clearTimeout: (id) => clock.clearTimeout(id),
      Date: FakeDate,
      window: windowObject,
    };
    const context = vm.createContext(sandbox);
    vm.runInContext(source, context, {
      filename: this.kind === 'old' ? 'net-v0.1.0.js' : path.join(ROOT, 'src', 'net.js'),
    });
    this.Net = windowObject.Net;
    assert.ok(this.Net && typeof this.Net.connect === 'function', 'net.js must export window.Net.connect');
    this.net = this.Net.connect((message) => this.onEvent(message));
  }

  invoke(command, args) {
    if (command === 'go') {
      const record = { code: args.code, far: args.far ?? null, friend: args.friend ?? null, page: args.page };
      if (this.goFailures > 0) {
        this.goFailures--;
        record.failed = true;
        this.goLog.push(record);
        return Promise.reject(new Error('go failed'));
      }
      this.goLog.push(record);
      if (this.page) this.oldPages.push(this.page);
      this.page = args.page;
      this.connected = false;
      this.activePeer = '';
      this.peer = null;
      return Promise.resolve();
    }
    if (command === 'say') {
      const payload = { ...args };
      const text = String(payload.text);
      let parsed = null;
      try {
        parsed = JSON.parse(text);
      } catch {}
      const entry = { payload, text, parsed };
      this.sayLog.push(entry);
      if (typeof this.sayHandler === 'function') {
        try {
          return Promise.resolve(this.sayHandler(payload, entry, this));
        } catch (error) {
          return Promise.reject(error);
        }
      }
      return this.defaultSay(payload);
    }
    return Promise.reject(new Error(`unexpected Tauri command: ${command}`));
  }

  defaultSay(payload) {
    if (!this.connected || !this.activePeer) return Promise.reject(new Error('offline'));
    if (this.kind === 'new' && payload.peerId !== this.activePeer) return Promise.reject(new Error('wrong peerId'));
    if (this.kind === 'old' && Object.prototype.hasOwnProperty.call(payload, 'peerId')) {
      return Promise.reject(new Error('old Tauri command has no peerId'));
    }
    const target = this.world.nodes.get(this.activePeer);
    if (!target || !target.connected || target.activePeer !== this.id || !target.page) {
      return Promise.reject(new Error('no authenticated link'));
    }
    const deliver = () => target.page.emit('m' + payload.text);
    if (this.world.deferred) {
      this.world.deferred.push(deliver);
      return Promise.resolve();
    }
    deliver();
    return Promise.resolve();
  }

  onEvent(message) {
    const snapshot = JSON.parse(JSON.stringify(message));
    this.events.push(snapshot);
    if (typeof this.accept === 'function') return this.accept(snapshot, this);
    return true;
  }

  emitNative(value) {
    assert.ok(this.page, `${this.id} has no active Tauri channel`);
    this.page.emit('n' + JSON.stringify(value));
  }

  emitRemote(value) {
    assert.ok(this.page, `${this.id} has no active Tauri channel`);
    this.page.emit('m' + JSON.stringify(value));
  }
}

class World {
  constructor() {
    this.clock = createClock();
    this.nodes = new Map();
    this.deferred = null;
  }

  createNode(options) {
    const node = new Node(this, options);
    assert.ok(!this.nodes.has(node.id), `duplicate node id ${node.id}`);
    this.nodes.set(node.id, node);
    return node;
  }

  async advance(ms) {
    await this.clock.advance(ms);
  }

  async flush() {
    await this.clock.flush();
  }

  async connect(a, b, { views = true, roles = ['host', 'guest'], friend = true } = {}) {
    assert.notEqual(a, b);
    a.connected = true;
    b.connected = true;
    a.activePeer = b.id;
    b.activePeer = a.id;
    a.peer = b;
    b.peer = a;
    this.deferred = [];
    try {
      if (friend) {
        a.emitNative({ friend: b.id });
        b.emitNative({ friend: a.id });
      }
      a.emitNative({ up: true, role: roles[0], peerId: b.id });
      b.emitNative({ up: true, role: roles[1], peerId: a.id });
      const queued = this.deferred;
      this.deferred = null;
      for (const deliver of queued) deliver();
    } finally {
      this.deferred = null;
    }
    if (views) {
      a.net.send({ t: 'view', v: { l: 0, r: 1280, top: 0 } });
      b.net.send({ t: 'view', v: { l: 0, r: 1280, top: 0 } });
    }
    await this.flush();
  }

  async disconnect(a, b) {
    a.connected = false;
    b.connected = false;
    a.activePeer = '';
    b.activePeer = '';
    a.emitNative({ up: false });
    b.emitNative({ up: false });
    await this.flush();
  }

  deliverToPeer(from, text) {
    const target = this.nodes.get(from.activePeer);
    assert.ok(target && target.page, 'target page must exist');
    target.page.emit('m' + text);
    return target;
  }
}

function laterEntries(node) {
  return node.sayLog.filter((entry) => entry.parsed?.t === 'later');
}

function ackEntries(node) {
  return node.sayLog.filter((entry) => entry.parsed?.t === 'mailAck');
}

function laterEvents(node) {
  return node.events.filter((message) => message.t === 'later');
}

test('新版双方回执：view 握手后逐封确认，重复投递只重发回执', async () => {
  const world = new World();
  const alice = world.createNode({ id: 'alice', seed: 11 });
  const bob = world.createNode({ id: 'bob', seed: 22 });
  await world.advance(0);
  await world.connect(alice, bob, { views: false });

  assert.equal(alice.net.send({ t: 'mail', kind: 'paper', text: '第一封' }), true);
  assert.equal(alice.net.pending, 1);
  assert.equal(laterEntries(alice).length, 0, '对方 view 未到前不能猜测其支持回执');

  assert.equal(alice.net.send({ t: 'view', v: { l: 0, r: 1000, top: 0 } }), true);
  assert.equal(alice.sayLog.find((entry) => entry.parsed?.t === 'view').parsed.mailAck, 1);
  await world.flush();
  assert.equal(alice.net.pending, 1);
  assert.equal(laterEntries(alice).length, 0);

  assert.equal(bob.net.send({ t: 'view', v: { l: 0, r: 1000, top: 0 } }), true);
  await world.flush();

  const firstEntries = laterEntries(alice);
  assert.equal(firstEntries.length, 1);
  const first = firstEntries[0].parsed;
  assert.equal(first.kind, 'paper');
  assert.equal(first.text, '第一封');
  assert.match(first.id, /^[a-z0-9]{24}$/);
  assert.deepEqual(laterEvents(bob).map((message) => message.text), ['第一封']);
  assert.equal(alice.net.pending, 0);
  assert.equal(alice.storage.getItem('duo-cats.outbox'), null);
  assert.equal(ackEntries(bob).length, 1);
  assert.equal(ackEntries(bob)[0].parsed.id, first.id);

  assert.equal(alice.net.send({ t: 'mail', kind: 'paper', text: '第二封' }), true);
  await world.flush();
  const secondEntries = laterEntries(alice);
  assert.equal(secondEntries.length, 2);
  assert.notEqual(secondEntries[1].parsed.id, first.id);
  assert.deepEqual(laterEvents(bob).map((message) => message.text), ['第一封', '第二封']);
  assert.equal(alice.net.pending, 0);

  bob.emitRemote({ ...first, t: 'later' });
  await world.flush();
  assert.deepEqual(laterEvents(bob).map((message) => message.text), ['第一封', '第二封']);
  assert.equal(ackEntries(bob).length, 3);
  alice.emitRemote({ t: 'mailAck', id: first.id });
  await world.flush();
  assert.equal(alice.net.pending, 0);

  assert.equal(bob.net.send({ t: 'mail', kind: 'paper', text: '回信' }), true);
  await world.flush();
  assert.equal(bob.net.pending, 0);
  assert.equal(laterEvents(alice).at(-1).text, '回信');
  assert.equal(ackEntries(alice).length, 1);
  assert.equal(ackEntries(alice)[0].parsed.id, laterEntries(bob)[0].parsed.id);
});

test('新版重试与重连：5 秒重发同 id，断线取消重试，重连续发并最终清空', async () => {
  const world = new World();
  const alice = world.createNode({ id: 'alice', seed: 31 });
  const bob = world.createNode({ id: 'bob', seed: 32 });
  await world.advance(0);
  await world.connect(alice, bob);
  await world.disconnect(alice, bob);

  assert.equal(alice.net.send({ t: 'mail', kind: 'paper', text: '重连后见' }), true);
  assert.equal(alice.net.pending, 1);
  assert.equal(laterEntries(alice).length, 0);

  await world.connect(alice, bob, { views: false });
  assert.equal(laterEntries(alice).length, 0);

  const attempts = [];
  const baseSay = alice.defaultSay.bind(alice);
  alice.sayHandler = (payload, entry) => {
    const parsed = JSON.parse(payload.text);
    if (parsed.t !== 'later') return baseSay(payload, entry);
    attempts.push(parsed);
    if (attempts.length === 1) return Promise.reject(new Error('temporary link error'));
    if (attempts.length === 2) return Promise.resolve();
    if (attempts.length === 3) {
      world.deliverToPeer(alice, payload.text);
      return Promise.resolve();
    }
    return Promise.resolve();
  };

  alice.net.send({ t: 'view', v: { l: 0, r: 1000, top: 0 } });
  bob.net.send({ t: 'view', v: { l: 0, r: 1000, top: 0 } });
  await world.flush();
  assert.equal(attempts.length, 1);
  assert.equal(alice.net.pending, 1);

  await world.disconnect(alice, bob);
  await world.advance(6000);
  assert.equal(attempts.length, 1, '断线后旧重试计时器必须失效');
  assert.equal(alice.net.pending, 1);

  await world.connect(alice, bob, { views: false });
  assert.equal(attempts.length, 1);
  alice.net.send({ t: 'view', v: { l: 0, r: 1000, top: 0 } });
  bob.net.send({ t: 'view', v: { l: 0, r: 1000, top: 0 } });
  await world.flush();
  assert.equal(attempts.length, 2);
  assert.equal(alice.net.pending, 1);

  await world.advance(4999);
  assert.equal(attempts.length, 2);
  await world.advance(1);
  assert.equal(attempts.length, 3);
  await world.flush();
  assert.equal(attempts[0].id, attempts[1].id);
  assert.equal(attempts[1].id, attempts[2].id);
  assert.equal(alice.net.pending, 0);
  assert.equal(alice.storage.getItem('duo-cats.outbox'), null);
  assert.equal(laterEvents(bob).filter((message) => message.text === '重连后见').length, 1);

  await world.advance(20000);
  assert.equal(attempts.length, 3);
});

test('旧 Windows 原版双向兼容：新版降级为无 id 不重试，旧版离线信由新版单次送达', async () => {
  const world = new World();
  const old = world.createNode({ id: 'old-win', kind: 'old', source: OLD_SOURCE, seed: 41 });
  const neu = world.createNode({ id: 'new-mac', kind: 'new', seed: 42 });
  await world.advance(0);
  await world.connect(old, neu);

  assert.equal(old.sayLog.find((entry) => entry.parsed?.t === 'view').parsed.mailAck, undefined);
  assert.equal(neu.sayLog.find((entry) => entry.parsed?.t === 'view').parsed.mailAck, 1);

  assert.equal(neu.net.send({ t: 'blanket', kind: 'blanket', at: 1000 }), true);
  old.net.send({ t: 'name', n: '旧版' });
  await world.flush();
  assert.ok(old.events.some((message) => message.t === 'blanket'));
  assert.ok(neu.events.some((message) => message.t === 'name' && message.n === '旧版'));

  await world.disconnect(old, neu);
  assert.equal(neu.net.send({ t: 'mail', kind: 'paper', text: '新给旧' }), true);
  assert.equal(neu.net.pending, 1);
  await world.connect(old, neu, { views: false });
  old.net.send({ t: 'view', v: { l: 0, r: 1000, top: 0 } });
  neu.net.send({ t: 'view', v: { l: 0, r: 1000, top: 0 } });
  await world.flush();

  const toOld = laterEntries(neu);
  assert.equal(toOld.length, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(toOld[0].parsed, 'id'), false);
  assert.equal(toOld[0].parsed.text, '新给旧');
  assert.equal(neu.net.pending, 0);
  assert.equal(neu.storage.getItem('duo-cats.outbox'), null);
  assert.match(neu.net.line, /旧版不支持回执，1 条未确认/);
  assert.deepEqual(laterEvents(old).map((message) => message.text), ['新给旧']);
  assert.equal(ackEntries(old).length, 0);
  await world.advance(5000);
  assert.equal(laterEntries(neu).length, 1, '旧版不支持回执时不应反复重试');

  await world.disconnect(old, neu);
  old.net.send({ t: 'mail', kind: 'paper', text: '旧给新' });
  const legacyQueue = JSON.parse(old.storage.getItem('duo-cats.mail'));
  assert.equal(legacyQueue.length, 1);
  assert.equal(legacyQueue[0].text, '旧给新');
  const acksBefore = ackEntries(neu).length;
  await world.connect(old, neu, { views: false });
  await world.flush();
  assert.deepEqual(laterEvents(neu).map((message) => message.text), ['旧给新']);
  assert.equal(old.storage.getItem('duo-cats.mail'), null);
  assert.equal(ackEntries(neu).length, acksBefore);
});

test('旧存储隔离：duo-cats.mail 只留档到 unassigned，新 outbox 仅恢复当前联系人有效项', async () => {
  const world = new World();
  const legacyRaw = JSON.stringify([
    { kind: 'paper', text: 'v0.1 旧信', at: 111 },
    { kind: 'blanket', text: '', at: 222 },
  ]);
  const validOne = 'a'.repeat(24);
  const validBlanket = 'e'.repeat(24);
  const outboxRaw = JSON.stringify([
    { to: 'bob', id: validOne, kind: 'paper', text: '有效一', at: 1000 },
    { to: 'alice', id: 'b'.repeat(24), kind: 'paper', text: '错误对象', at: 1000 },
    { to: 'bob', id: 'bad', kind: 'paper', text: '坏编号', at: 1000 },
    { to: 'bob', id: 'c'.repeat(24), kind: 'paper', text: 'x'.repeat(81), at: 1000 },
    { to: 'bob', id: 'd'.repeat(24), kind: 'rope', text: '坏类型', at: 1000 },
    { to: 'bob', id: validBlanket, kind: 'blanket', text: '', at: 2000 },
    { to: 'bob', id: 'f'.repeat(24), kind: 'paper', text: '无时间' },
  ]);
  const node = world.createNode({
    id: 'legacy',
    seed: 51,
    storage: {
      'duo-cats.code': OWN_CODE,
      'duo-cats.contact': 'bob',
      'duo-cats.friend': 'bob',
      'duo-cats.met': '1',
      'duo-cats.mail': legacyRaw,
      'duo-cats.outbox': outboxRaw,
    },
  });
  const bob = world.createNode({ id: 'bob', seed: 52 });
  await world.advance(0);

  assert.equal(node.storage.getItem('duo-cats.unassigned'), legacyRaw);
  assert.equal(node.storage.getItem('duo-cats.mail'), null);
  assert.equal(node.net.pending, 2);

  await world.connect(node, bob);
  const sent = laterEntries(node).map((entry) => entry.parsed);
  assert.deepEqual(sent.map((item) => item.text), ['有效一', '']);
  assert.deepEqual(sent.map((item) => item.id), [validOne, validBlanket]);
  assert.equal(sent.some((item) => item.text === 'v0.1 旧信'), false);
  assert.equal(node.net.pending, 0);
  assert.equal(node.storage.getItem('duo-cats.outbox'), null);

  const kept = JSON.stringify([{ kind: 'paper', text: '已经隔离过', at: 1 }]);
  const second = world.createNode({
    id: 'legacy-second',
    seed: 53,
    storage: { 'duo-cats.unassigned': kept, 'duo-cats.mail': legacyRaw },
  });
  const peer = world.createNode({ id: 'peer', seed: 54 });
  await world.advance(0);
  assert.equal(second.storage.getItem('duo-cats.unassigned'), kept);
  assert.equal(second.net.pending, 0);
  await world.connect(second, peer);
  assert.equal(laterEvents(peer).length, 0);
  assert.equal(laterEntries(second).length, 0);
});

test('换人与过期通知：切换联系人清空旧队列，旧通道事件和旧回执不能污染新会话', async () => {
  const world = new World();
  const alice = world.createNode({ id: 'alice', seed: 61 });
  const bob = world.createNode({ id: 'bob', seed: 62 });
  const carol = world.createNode({ id: 'carol', seed: 63 });
  await world.advance(0);
  await world.connect(alice, bob);

  const held = [];
  const baseSay = alice.defaultSay.bind(alice);
  alice.sayHandler = (payload, entry) => {
    const parsed = JSON.parse(payload.text);
    if (parsed.t !== 'later') return baseSay(payload, entry);
    return new Promise((resolve, reject) => held.push({ resolve, reject, parsed }));
  };
  assert.equal(alice.net.send({ t: 'mail', kind: 'paper', text: '给Bob' }), true);
  await world.flush();
  assert.equal(held.length, 1);
  const oldId = held[0].parsed.id;
  const oldChannel = alice.page;

  alice.emitNative({ friend: 'mallory' });
  await world.flush();
  assert.equal(alice.storage.getItem('duo-cats.friend'), 'bob', '原生 friend 通知不能在认证 up 前改联系人');

  alice.net.welcome('carol');
  await world.advance(0);
  assert.equal(alice.net.pending, 0);
  assert.equal(alice.storage.getItem('duo-cats.outbox'), null);
  assert.equal(alice.storage.getItem('duo-cats.contact'), null);
  assert.equal(alice.storage.getItem('duo-cats.friend'), 'carol');
  assert.equal(alice.storage.getItem('duo-cats.far'), null);

  held[0].resolve();
  await world.flush();
  await world.advance(6000);
  assert.equal(laterEntries(alice).filter((entry) => entry.parsed.text === '给Bob').length, 1);
  assert.equal(alice.net.pending, 0);

  const eventsBefore = alice.events.length;
  oldChannel.emit('n' + JSON.stringify({ up: true, role: 'host', peerId: 'bob' }));
  oldChannel.emit('n' + JSON.stringify({ up: false }));
  oldChannel.emit('n' + JSON.stringify({ friend: 'bob' }));
  oldChannel.emit('n' + JSON.stringify({ online: false }));
  oldChannel.emit('m' + JSON.stringify({ t: 'later', id: 'x'.repeat(24), kind: 'paper', text: 'stale', at: 1 }));
  oldChannel.emit('m' + JSON.stringify({ t: 'name', n: 'stale' }));
  await world.flush();
  assert.equal(alice.events.length, eventsBefore);
  assert.equal(alice.storage.getItem('duo-cats.contact'), null);

  await world.connect(alice, carol);
  assert.equal(alice.storage.getItem('duo-cats.contact'), 'carol');
  assert.equal(laterEvents(carol).length, 0, '旧联系人的信不能发给新联系人');

  const heldAgain = [];
  alice.sayHandler = (payload, entry) => {
    const parsed = JSON.parse(payload.text);
    if (parsed.t !== 'later') return baseSay(payload, entry);
    return new Promise((resolve, reject) => heldAgain.push({ resolve, reject, parsed }));
  };
  assert.equal(alice.net.send({ t: 'mail', kind: 'paper', text: '给Carol' }), true);
  await world.flush();
  assert.equal(heldAgain.length, 1);
  const newId = heldAgain[0].parsed.id;
  assert.notEqual(newId, oldId);

  alice.emitRemote({ t: 'mailAck', id: oldId });
  alice.emitNative({ friend: 'bob' });
  await world.flush();
  assert.equal(alice.net.pending, 1, '旧 id 的回执不能确认新信');
  assert.equal(alice.storage.getItem('duo-cats.friend'), 'carol');

  heldAgain[0].resolve();
  await world.flush();
  alice.emitRemote({ t: 'mailAck', id: newId });
  await world.flush();
  assert.equal(alice.net.pending, 0);
  await world.advance(6000);
  assert.equal(laterEntries(alice).filter((entry) => entry.parsed.text === '给Carol').length, 1);

  await world.disconnect(alice, carol);
  assert.equal(alice.net.send({ t: 'mail', kind: 'paper', text: '换码前' }), true);
  const joinResult = alice.net.join(carol.net.code());
  assert.equal(joinResult, '');
  await world.advance(0);
  assert.equal(alice.net.pending, 0);
  assert.equal(alice.storage.getItem('duo-cats.outbox'), null);
});

test('队列满与写入失败：离线最多 8 封，写入失败不污染内存和存储', async () => {
  const world = new World();
  const alice = world.createNode({ id: 'alice', seed: 71 });
  const bob = world.createNode({ id: 'bob', seed: 72 });
  await world.advance(0);
  await world.connect(alice, bob);
  await world.disconnect(alice, bob);

  for (let i = 1; i <= 8; i++) {
    assert.equal(alice.net.send({ t: 'mail', kind: 'paper', text: `第${i}封` }), true);
  }
  assert.equal(alice.net.pending, 8);
  assert.equal(JSON.parse(alice.storage.getItem('duo-cats.outbox')).length, 8);
  assert.equal(alice.net.send({ t: 'mail', kind: 'paper', text: '第九封' }), false);
  assert.equal(alice.net.pending, 8);
  assert.equal(alice.net.send({ t: 'mail', kind: 'rope', text: '无效类型' }), false);

  const beforeFailure = alice.storage.getItem('duo-cats.outbox');
  alice.storage.failNextWrite();
  assert.equal(alice.net.send({ t: 'mail', kind: 'paper', text: '写不进去' }), false);
  assert.equal(alice.net.pending, 8);
  assert.equal(alice.storage.getItem('duo-cats.outbox'), beforeFailure);

  await world.connect(alice, bob);
  await world.flush();
  const expected = Array.from({ length: 8 }, (_, index) => `第${index + 1}封`);
  assert.deepEqual(laterEntries(alice).map((entry) => entry.parsed.text), expected);
  assert.deepEqual(laterEvents(bob).map((message) => message.text), expected);
  assert.equal(alice.net.pending, 0);
  assert.equal(alice.storage.getItem('duo-cats.outbox'), null);
});

test('接收端队列满：不记已读也不回执，重试腾位后只送达一次', async () => {
  const world = new World();
  const alice = world.createNode({ id: 'alice', seed: 81 });
  const bob = world.createNode({ id: 'bob', seed: 82 });
  let full = true;
  let attempts = 0;
  bob.accept = (message) => {
    if (message.t !== 'later') return true;
    attempts++;
    return !full;
  };
  await world.advance(0);
  await world.connect(alice, bob);

  assert.equal(alice.net.send({ t: 'mail', kind: 'paper', text: '等腾位' }), true);
  await world.flush();
  assert.equal(attempts, 1);
  assert.equal(alice.net.pending, 1);
  const firstId = laterEntries(alice)[0].parsed.id;
  assert.equal(ackEntries(bob).length, 0);

  await world.advance(5000);
  assert.equal(attempts, 2);
  assert.equal(alice.net.pending, 1);
  assert.equal(ackEntries(bob).length, 0);

  full = false;
  await world.advance(5000);
  assert.equal(attempts, 3);
  assert.equal(alice.net.pending, 0);
  assert.equal(ackEntries(bob).length, 1);
  assert.equal(laterEvents(bob).length, 3);

  bob.emitRemote({ t: 'later', id: firstId, kind: 'paper', text: '等腾位', at: world.clock.now() });
  await world.flush();
  assert.equal(attempts, 3, '已接收的 id 不应再次进入回调');
  assert.equal(ackEntries(bob).length, 2);
  assert.equal(alice.net.pending, 0);
});

test('远端控制事件过滤：伪造生命周期/审批事件不进入回调', async () => {
  const world = new World();
  const alice = world.createNode({ id: 'alice', seed: 91 });
  const bob = world.createNode({ id: 'bob', seed: 92 });
  await world.advance(0);
  await world.connect(alice, bob);
  const before = alice.events.length;

  const controls = [
    { t: 'hello', slot: 1, peer: true },
    { t: 'join', host: 0 },
    { t: 'leave' },
    { t: 'lost' },
    { t: 'stranger', id: 'x' },
    { t: 'full' },
    { t: 'nocode' },
    { t: 'slow' },
    { t: 'file' },
    { t: 'info' },
    { t: 'moved' },
  ];
  for (const message of controls) alice.emitRemote(message);
  await world.flush();
  assert.deepEqual(alice.events.slice(before), []);

  const normalBefore = alice.events.length;
  alice.emitRemote({ t: 'name', n: 'Bob' });
  alice.emitRemote({ t: 'state', s: 'busy', m: 'stay', w: 'follow', z: 1 });
  await world.flush();
  assert.deepEqual(alice.events.slice(normalBefore).map((message) => message.t), ['name', 'state']);

  const beforeDisconnect = alice.events.length;
  alice.emitNative({ up: false });
  await world.flush();
  assert.deepEqual(alice.events.slice(beforeDisconnect).map(m => m.t), ['leave', 'info'], '本地断开后刷新状态栏');
});

test('远端邮件校验：畸形 id 与无效类型不进入回调，旧式 later 无 id 仍兼容', async () => {
  const world = new World();
  const alice = world.createNode({ id: 'alice', seed: 93 });
  const bob = world.createNode({ id: 'bob', seed: 94 });
  await world.advance(0);
  await world.connect(alice, bob);

  const before = alice.events.length;
  for (const badId of ['', 'bad', 'a'.repeat(23), 'A'.repeat(24), 'a'.repeat(25)]) {
    alice.emitRemote({ t: 'later', id: badId, kind: 'paper', text: '坏编号', at: 1 });
  }
  alice.emitRemote({ t: 'later', kind: 'rope', text: '无编号坏类型', at: 1 });
  await world.flush();
  assert.equal(alice.events.length, before, '带 id 的 later 必须校验 id，旧式 later 也必须校验邮件类型');

  const acksBefore = ackEntries(alice).length;
  alice.emitRemote({ t: 'later', id: 'z'.repeat(24), kind: 'rope', text: '', at: 1 });
  await world.flush();
  assert.equal(alice.events.length, before);
  assert.equal(ackEntries(alice).length, acksBefore);

  alice.emitRemote({ t: 'later', kind: 'paper', text: '旧式信', at: 1 });
  await world.flush();
  assert.equal(alice.events.length, before + 1);
  assert.equal(alice.events.at(-1).t, 'later');
  assert.equal(alice.events.at(-1).text, '旧式信');
  assert.equal(ackEntries(alice).length, acksBefore);
});

test('连接服务失败后 5 秒重试，恢复后继续原队列且忽略旧通道通知', async () => {
  const world = new World();
  const alice = world.createNode({
    id: 'alice',
    seed: 101,
    storage: {
      'duo-cats.code': OWN_CODE,
      'duo-cats.contact': 'bob',
      'duo-cats.friend': 'bob',
      'duo-cats.met': '1',
      'duo-cats.outbox': JSON.stringify([
        { to: 'bob', id: 'q'.repeat(24), kind: 'paper', text: '留到重连', at: 123 },
      ]),
    },
  });
  const bob = world.createNode({ id: 'bob', seed: 102 });
  alice.goFailures = 1;
  await world.advance(0);
  assert.equal(alice.goLog.length, 1);
  assert.equal(alice.goLog[0].failed, true);
  assert.match(alice.net.line, /暂时连不上配对服务，正在重试/);
  assert.equal(alice.net.pending, 1);
  const failedPage = alice.goLog[0].page;

  await world.advance(4999);
  assert.equal(alice.goLog.length, 1);
  await world.advance(1);
  assert.equal(alice.goLog.length, 2);
  assert.equal(alice.goLog[1].failed, undefined);
  assert.equal(alice.net.pending, 1);

  const eventsBefore = alice.events.length;
  failedPage.emit('n' + JSON.stringify({ up: true, role: 'guest', peerId: 'bob' }));
  failedPage.emit('n' + JSON.stringify({ up: false }));
  await world.flush();
  assert.equal(alice.events.length, eventsBefore);
  assert.equal(alice.storage.getItem('duo-cats.contact'), 'bob');

  await world.connect(alice, bob);
  await world.flush();
  assert.equal(alice.net.pending, 0);
  assert.deepEqual(laterEvents(bob).map((message) => message.text), ['留到重连']);
  assert.equal(laterEntries(alice).length, 1);
  assert.equal(laterEntries(alice)[0].parsed.id, 'q'.repeat(24));
});
