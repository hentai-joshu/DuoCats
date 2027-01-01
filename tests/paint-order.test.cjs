'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../src/net.js'), 'utf8');
const drain = () => new Promise(resolve => setImmediate(resolve));

function desktop() {
  const calls = [], items = new Map();
  let channel;
  function invoke(cmd, args) {
    if (cmd === 'go') { channel = args.page; return Promise.resolve(); }
    assert.equal(cmd, 'say');
    const m = JSON.parse(args.text);
    if (m.t !== 'look' && m.t !== 'coatPaint' && m.t !== 'coatPaintChunk') {
      calls.push({ ...m, peerId: args.peerId });
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => calls.push({ ...m, peerId: args.peerId, resolve, reject }));
  }
  const window = { __TAURI__: { core: { Channel: class {}, invoke } } };
  const localStorage = { getItem: k => items.get(k), setItem: (k, v) => items.set(k, v), removeItem: k => items.delete(k) };
  vm.runInNewContext(source, { window, localStorage, crypto: require('node:crypto').webcrypto,
    setTimeout(fn, delay) { assert.equal(delay, 0); fn(); }, clearTimeout() {} }, { filename: 'net.js' });
  const net = window.Net.connect(() => {});
  const emit = m => channel.onmessage('n' + JSON.stringify(m));
  const up = peerId => emit({ up: true, role: 'host', peerId });
  return { net, calls, emit, up, view: () => channel.onmessage('m{"t":"view"}') };
}

test('慢外观发送时按轮次串行，坐标、互动和纸条不等待', async () => {
  const { net, calls, up, view } = desktop();
  assert.equal(net.send({ t: 'look' }), false);
  up('a'); view();
  const paint = { t: 'coatPaint', id: 'mo', appearance: { paint: [1] } };
  for (const m of [{ t: 'look', id: 'mo' }, paint, { t: 'look', id: 'nuo' }, { t: 'coatPaint', id: 'nuo' }]) {
    assert.equal(net.send(m), true);
  }
  paint.appearance.paint[0] = 2;
  await drain();
  assert.deepEqual(calls.map(m => m.t), ['look']);
  for (const m of [{ t: 'p' }, { t: 'ev' }, { t: 'mail', kind: 'paper', text: '来玩' }]) assert.equal(net.send(m), true);
  assert.deepEqual(calls.map(m => m.t), ['look', 'p', 'ev', 'later']);
  calls[0].resolve(); await drain();
  assert.equal(calls.length, 5);
  assert.deepEqual(calls[4].appearance.paint, [1]);
  calls[4].reject(new Error('temporary failure')); await drain();
  assert.equal(calls.length, 6);
  calls[5].resolve(); await drain();
  assert.deepEqual(calls.filter(m => m.id).map(m => [m.t, m.id]),
    [['look', 'mo'], ['coatPaint', 'mo'], ['look', 'nuo'], ['coatPaint', 'nuo']]);
  calls[6].resolve(); await drain();
});

for (const next of ['a', 'b']) test(`重连${next === 'a' ? '同一对象' : '换人'}后放弃旧外观队列且新发送不等待旧调用`, async () => {
  const { net, calls, up, emit } = desktop();
  up('a');
  net.send({ t: 'look', id: 'old' });
  net.send({ t: 'coatPaint', id: 'old' });
  net.send({ t: 'coatPaintChunk', id: 'old', index: 0 });
  await drain();
  emit({ up: false });
  assert.equal(net.send({ t: 'coatPaint' }), false);
  up(next);
  net.send({ t: 'look', id: 'new' });
  net.send({ t: 'coatPaint', id: 'new' });
  for (const index of [0, 1]) net.send({ t: 'coatPaintChunk', id: 'new', index });
  await drain();
  assert.deepEqual(calls.map(m => [m.id, m.peerId]), [['old', 'a'], ['new', next]]);
  calls[0].resolve(); await drain();
  assert.equal(calls.length, 2);
  calls[1].resolve(); await drain();
  assert.deepEqual(calls.map(m => m.t), ['look', 'look', 'coatPaint']);
  assert.equal(calls[2].id, 'new');
  assert.equal(calls[2].peerId, next);
  calls[2].resolve(); await drain();
  assert.equal(calls.length, 4);
  calls[3].resolve(); await drain();
  assert.deepEqual(calls.slice(3).map(m => [m.t, m.peerId, m.index]),
    [['coatPaintChunk', next, 0], ['coatPaintChunk', next, 1]]);
  calls[4].resolve();
});

test('WebSocket buffers drain all paint chunks in order and discard stale transfers', () => {
  const sent = [], timers = new Set();
  let socket;
  class WebSocket {
    constructor() { socket = this; this.readyState = 1; this.bufferedAmount = 0; }
    send(text) { sent.push(JSON.parse(text).index); this.bufferedAmount += 15000; }
  }
  const window = { fetch: async () => ({ ok: false }) };
  vm.runInNewContext(source, { window, WebSocket, URL, location: new URL('http://localhost:5270/?room=cats'),
    crypto: require('node:crypto').webcrypto, localStorage: { getItem: () => null, setItem() {} },
    setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); } });
  const net = window.Net.connect(() => {});
  const tick = () => { socket.bufferedAmount = 0; for (const fn of [...timers]) { timers.delete(fn); fn(); } };
  const batch = Array.from({length: 14}, (_, index) => index);
  for (const index of batch) assert.equal(net.send({t:'coatPaintChunk', index}), true);
  assert.equal(sent.length, 5);
  assert.equal(timers.size, 1);
  tick(); tick();
  assert.deepEqual(sent, batch);
  assert.equal(timers.size, 0);
  socket.bufferedAmount = 65536;
  net.send({t:'coatPaintChunk', index:14});
  socket.onmessage({data: JSON.stringify({t:'leave'})});
  tick();
  assert.deepEqual(sent, batch);
});
