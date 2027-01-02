'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'src', 'net.js'), 'utf8');
const ABC = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function makeCode(prefix = '23456789ABC') {
  const base = [...prefix].slice(0, 11).join('');
  const check = ABC[[...base].reduce((value, char, index) => (value * 7 + ABC.indexOf(char) + index) % 32, 11)];
  return base + check;
}

function createClock() {
  let now = 1_700_000_000_000;
  let nextId = 0;
  const jobs = new Map();
  return {
    now: () => now,
    setTimeout(fn, delay, ...args) {
      const id = ++nextId;
      jobs.set(id, { id, at: now + Math.max(0, Number(delay) || 0), fn, args });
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
        for (let i = 0; i < 20; i++) await Promise.resolve();
      }
      now = target;
      for (let i = 0; i < 20; i++) await Promise.resolve();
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

function createNode(initial = {}) {
  const clock = createClock();
  const data = new Map(Object.entries(initial).map(([key, value]) => [String(key), String(value)]));
  const storage = {
    getItem(key) { return data.has(String(key)) ? data.get(String(key)) : null; },
    setItem(key, value) { data.set(String(key), String(value)); },
    removeItem(key) { data.delete(String(key)); },
  };
  const events = [];
  const pages = [];
  const goLog = [];
  let seed = 17;
  const crypto = {
    getRandomValues(array) {
      for (let i = 0; i < array.length; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        array[i] = seed & 0xff;
      }
      return array;
    },
  };
  const windowObject = {
    __TAURI__: {
      core: {
        Channel: FakeChannel,
        invoke(command, args) {
          if (command === 'go') {
            goLog.push(args);
            pages.push(args.page);
            return Promise.resolve();
          }
          if (command === 'say') return Promise.resolve();
          return Promise.reject(new Error(`unexpected Tauri command: ${command}`));
        },
      },
    },
  };
  const context = vm.createContext({
    console,
    crypto,
    localStorage: storage,
    setTimeout: (...args) => clock.setTimeout(...args),
    clearTimeout: (id) => clock.clearTimeout(id),
    Date: class extends Date { static now() { return clock.now(); } },
    window: windowObject,
  });
  vm.runInContext(SOURCE, context, { filename: path.join(ROOT, 'src', 'net.js') });
  const net = windowObject.Net.connect((message) => events.push(JSON.parse(JSON.stringify(message))));
  return {
    clock,
    storage,
    events,
    pages,
    goLog,
    net,
    emit(value) {
      assert.ok(pages.length > 0, 'no active Tauri channel');
      pages.at(-1).emit('n' + JSON.stringify(value));
    },
  };
}

function stateOf(node) {
  return JSON.parse(JSON.stringify(node.net.state));
}

test('net.state reports idle, dialing, live route and clamps path data without changing existing API', async () => {
  const node = createNode();
  await node.clock.advance(0);

  for (const key of ['app', 'letters', 'group', 'nets', 'far', 'pending', 'line', 'hint', 'state']) {
    assert.ok(key in node.net, `existing API missing ${key}`);
  }
  for (const key of ['welcome', 'code', 'link', 'join', 'leave', 'renew', 'send']) {
    assert.equal(typeof node.net[key], 'function', `existing API missing ${key}`);
  }
  assert.equal(node.net.app, true);
  assert.deepEqual(stateOf(node), { up: false, online: null, road: '', ms: 0, trouble: '', dialing: false });

  node.emit({ online: false });
  assert.equal(node.net.state.online, false);
  assert.equal(node.net.state.trouble, '');
  assert.match(node.net.line, /暂时连不上配对服务，正在重试/);
  node.emit({ online: true });
  assert.equal(node.net.state.online, true);

  node.emit({ up: true, role: 'host', peerId: 'bob' });
  assert.deepEqual(stateOf(node), { up: true, online: true, road: '', ms: 0, trouble: '', dialing: false });
  node.emit({ by: 'relay', ms: 432 });
  assert.equal(node.net.state.road, 'relay');
  assert.equal(node.net.state.ms, 432);
  assert.equal(node.net.line, '经中继转发，来回 432 毫秒');
  assert.match(node.net.hint, /Tailscale/);

  node.emit({ by: 'not-a-road', ms: 99999 });
  assert.equal(node.net.state.road, 'relay', 'unknown road falls back to relay');
  assert.equal(node.net.state.ms, 9999, 'latency is clamped to 9999');
  node.emit({ by: 'tail', ms: -5 });
  assert.equal(node.net.state.road, 'tail');
  assert.equal(node.net.state.ms, 0, 'negative latency is clamped to zero');
  assert.equal(node.net.hint, '');

  node.emit({ up: false });
  assert.equal(node.net.state.up, false);
  assert.equal(node.net.state.road, '');
  assert.equal(node.net.state.ms, 0);
  assert.equal(node.net.line, '');

  const farCode = makeCode('23456789ABC');
  assert.equal(node.net.join(farCode), '');
  await node.clock.advance(0);
  assert.equal(node.net.state.dialing, true);
  assert.equal(node.net.state.up, false);
  assert.equal(node.net.state.road, '');
  assert.equal(node.net.state.ms, 0);
});

test('nobody and missed distinguish diagnostics, escalate after four attempts, and reset on reconnect or reopen', async () => {
  const node = createNode();
  await node.clock.advance(0);
  const first = '还没找到对方，对方的双猫开着吗？';
  const retry = '还没接通，正在接着试。';
  const push = '试了好几次了：请对方也填一下你的码，有的网络只有一边能拨通';

  node.emit({ nobody: true });
  assert.equal(node.net.state.trouble, first);
  assert.equal(node.net.line, first);
  assert.equal(node.net.state.up, false);
  for (let i = 2; i <= 4; i++) {
    node.emit({ nobody: true });
    assert.equal(node.net.state.trouble, first, `attempt ${i} stays concise`);
  }
  node.emit({ nobody: true });
  assert.equal(node.net.state.trouble, first + push);

  node.emit({ missed: true });
  assert.equal(node.net.state.trouble, retry + push);
  assert.equal(node.net.line, retry + push);

  node.emit({ up: true, role: 'guest', peerId: 'bob' });
  assert.equal(node.net.state.trouble, '');
  assert.equal(node.net.state.up, true);
  node.emit({ up: false });
  node.emit({ nobody: true });
  assert.equal(node.net.state.trouble, first, 'authenticated up resets attempt count');

  for (let i = 0; i < 4; i++) node.emit({ nobody: true });
  assert.equal(node.net.state.trouble, first + push);
  assert.equal(node.net.join(makeCode('23456789ABC')), '');
  await node.clock.advance(0);
  assert.equal(node.net.state.trouble, '');
  node.emit({ nobody: true });
  assert.equal(node.net.state.trouble, first, 'opening a new channel resets attempt count');

  node.emit({ old: true });
  assert.equal(node.net.state.trouble, '对方的版本和这边不一样，两边都要换成同一版');
  node.emit({ asked: true });
  assert.equal(node.net.state.trouble, '对方那边在问是不是你，等对方点“让进来”');
});
