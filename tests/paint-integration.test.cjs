'use strict';
// main.js + index.html + style.css 的绘制集成：固定标准款、旧 seed 保留与恢复标准款、
// 手绘编辑器的桌面穿透/事件守卫、未保存不发网、coatPaint 关联校验与重连/换人保护。
// 需要运行 main.js 逻辑的地方，直接从 main.js 源码切片放进独立 vm 环境执行（不复制实现）。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const A = require('../src/appearance.js');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'src/style.css'), 'utf8');
const main = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');

function loadLooks() {
  const win = {};
  const ctx = vm.createContext({ window: win, console, Math });
  for (const f of ['src/cat-pose.js', 'src/looks.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });
  }
  return win.CatLooks;
}
const plain = (v) => JSON.parse(JSON.stringify(v));
const same = (actual, expected, msg) => assert.deepEqual(plain(actual), plain(expected), msg);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

function fakeStorage() {
  const map = new Map();
  return { map, getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)) };
}

// 与 main.js 的 applyLocalLook 同形：写 store，并在本机猫变化时立即推送给对端。
function localApplier(L, store, netSends, log) {
  const sync = A.createLookSync({ CatLooks: L, send: (m) => { netSends.push(plain(m)); return true; }, delay: 50 });
  const fn = (side, raw, opts) => {
    log.push({ side, raw: plain(raw), opts: plain(opts) });
    const norm = store.set(side, raw, true);
    if (side === 'me') sync.sendNow(norm, false);
    return norm;
  };
  return fn;
}

function sliceBetween(startNeedle, endNeedle, from = 0) {
  const s = main.indexOf(startNeedle, from);
  const e = main.indexOf(endNeedle, s + 1);
  assert.ok(s >= 0 && e > s, `源码切片存在：${startNeedle} .. ${endNeedle}`);
  return main.slice(s, e);
}

// 在独立 vm realm 里执行 main.js 的 openPaintEditor 定义并驱动它。
function editorEnv(overrides = {}) {
  const L = overrides.L || loadLooks();
  const storage = fakeStorage();
  const store = overrides.store || A.createStore({ CatLooks: L, storage });
  const netSends = [], log = [], hints = [], kb = [], classes = new Set();
  const applyLocalLook = localApplier(L, store, netSends, log);
  const paintBtn = { disabled: false };
  let captured = null, openCount = 0;
  const E = overrides.editor || {
    open(o) { captured = o; openCount++; return { close() { o.onClose(); } }; },
  };
  const state = { side: 'me', peer: false };
  const sandbox = {
    window: { CatPaintEditor: E },
    document: {
      body: { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) } },
      querySelector: () => ({ dataset: { tab: 'look' } }),
    },
    $: (id) => (id === 'look-paint' ? paintBtn : { disabled: false }),
    lookSide: () => state.side,
    flashLookHint: (t) => hints.push(t),
    wish: { open: 'set' },
    closeMenu: () => { sandbox.menuClosed = (sandbox.menuClosed || 0) + 1; },
    press: null, letUp: () => { sandbox.letUpCalls = (sandbox.letUpCalls || 0) + 1; }, letGo: () => {}, endHand: () => {},
    cursorCtl: { sync: () => { sandbox.cursorSyncs = (sandbox.cursorSyncs || 0) + 1; } },
    DESK: true, MAC: false,
    keyboard: (on, take) => kb.push([on, !!take]),
    desk: (kind, payload) => { (sandbox.desks = sandbox.desks || []).push([kind, payload]); },
    feltAt: 0, onMine: false, paintLeaseTimer: null,
    performance: { now: () => Date.now() },
    setInterval: (...a) => globalThis.setInterval(...a),
    clearInterval: (id) => globalThis.clearInterval(id),
    sense: () => { sandbox.senseCalls = (sandbox.senseCalls || 0) + 1; },
    openSettings: (tab) => { sandbox.reopenedTab = tab; },
    syncLookEditor: () => {}, showLooks: () => {},
    A, lookStore: store, applyLocalLook,
    felt: 'initial', paintSession: null,
    console: { error: () => {} },
  };
  Object.defineProperty(sandbox, 'peer', { get: () => state.peer, set: (v) => { state.peer = v; } });
  const ctx = vm.createContext(sandbox);
  vm.runInContext(sliceBetween('  function stopPaintFeelTimer() {', "  $('tab-look').addEventListener('click', (e) => {"), ctx);
  const call = (expr) => vm.runInContext(expr, ctx);
  return {
    L, store, storage, netSends, log, hints, kb, classes, paintBtn, state, sandbox, capturedRef: () => captured,
    get openCount() { return openCount; },
    get opts() { return captured; },
    get openSession() { return call('paintSession'); },
    open: () => call('openPaintEditor()'),
  };
}

test('index.html / style.css 接线：绘制入口与脚本顺序、无随机换花残留', () => {
  const idx = (needle) => html.indexOf(needle);
  assert.ok(idx('src/paint-editor.css') > 0, 'paint-editor.css 已引入');
  for (const f of ['src/looks.js', 'src/cat-pose.js', 'src/cat-render.js', 'src/appearance.js']) {
    assert.ok(idx(`src="${f}"`) < idx('src/paint-editor.js'), `${f} 在 paint-editor.js 之前`);
  }
  assert.ok(idx('src/paint-editor.js') < idx('src/main.js'), 'paint-editor.js 在 main.js 之前');
  assert.ok(html.includes('id="look-paint"'), '有绘制花色按钮');
  assert.ok(html.includes('id="look-standard"'), '有恢复标准款按钮');
  assert.ok(html.includes('>绘制花色<') && html.includes('>恢复标准款<'), '按钮文案');
  assert.ok(!html.includes('look-reseed'), 'index.html 不再出现 look-reseed');
  assert.ok(!main.includes('look-reseed') && !main.includes('nextPatternSeed') && !main.includes('lastBreedSeed'), 'main.js 无随机换花逻辑');
  assert.ok(!main.includes('换一组') && !html.includes('换一组'), '无换花提示文案');
  assert.ok(!css.includes('look-reseed'), 'style.css 无 look-reseed 样式');
  assert.ok(css.includes('.look-paint-row'), 'style.css 有绘制按钮行样式');
});

test('事件、指针与穿透守卫：编辑期间不漏给猫，整窗实心且恢复', () => {
  assert.ok(main.includes('isBlocked: () => !!paintSession ||'), 'cursor 控制被 paintSession 阻断（不隐藏系统指针）');
  for (const type of ['contextmenu', 'dblclick', 'auxclick', 'wheel', 'keydown']) {
    const at = main.indexOf(`\n  addEventListener('${type}'`);
    assert.ok(at > 0, `找到 ${type} 监听`);
    assert.ok(main.slice(at, at + 180).includes('if (paintSession) return;'), `${type} 监听含守卫`);
  }
  const pd = main.indexOf("\n  addEventListener('pointerdown', (e) => {");
  assert.ok(main.slice(pd, pd + 120).includes('if (paintSession) return;'), 'pointerdown 捕获监听守卫');
  assert.ok(/function roam\(e\) \{\s*if \(paintSession\) return;/.test(main), 'roam 首行守卫');
  assert.ok(main.includes("if (m === 'cursor:front' || m === 'cursor:back')"), 'hear 编辑期只放行前后台通知');
  assert.ok(main.includes("desk('feel', { solid: true, own: null })"), '编辑期桌面实心 own=null');
  assert.ok(main.includes('!paintSession && wish.open === \'set\' && !$(\'tab-look\').hidden'), '编辑期暂停后台 drawLookPreview');
  assert.ok(main.includes('set.screens && !wish.open && !paintSession'), '编辑期暂停 roam 上报');
  assert.ok(main.includes('function openPaintEditor()') && main.includes('window.duo') && main.includes('paint: {'), '测试钩子暴露 paint');
});

test('chooseBreedFor：重选奶牛/三花固定标准款（无 seed），立即应用', () => {
  const start = main.indexOf('  function chooseBreedFor(who, base) {');
  assert.ok(start > 0);
  const code = main.slice(start, main.indexOf('\n  }\n', start) + 4);
  const ctx = vm.createContext({ peer: false, calls: [], applyLocalLook: (side, raw, opts) => { ctx.calls.push({ side, raw, opts }); } });
  vm.runInContext(code, ctx);
  vm.runInContext("chooseBreedFor('me', 'nainiu'); chooseBreedFor('me', 'sanhua'); chooseBreedFor('me', 'mo');", ctx);
  same(plain(ctx.calls).map((c) => c.raw), [{ base: 'nainiu' }, { base: 'sanhua' }, { base: 'mo' }]);
  assert.ok(ctx.calls.every((c) => !own(c.raw, 'seed') && c.side === 'me' && c.opts.immediate === true));
  // 即使传入旧的额外 seed 字段也不存在：重选只给 base。
  assert.ok(ctx.calls.every((c) => Object.keys(c.raw).length === 1));
});

test('openPaintEditor：未保存取消不发网、不改 store；保存走 {...look, paint} 并推送', () => {
  const env = editorEnv();
  env.store.set('me', { base: 'nainiu', seed: 1234 });
  const seedBefore = env.store.get('me').seed;
  assert.equal(seedBefore, 1234);

  // 1) 取消：编辑器自身的 close 只触发 onClose。
  const paint = { plain: false, marks: [[0, 1, 2, 3, 6, '#123456']] };
  const h1 = env.open();
  assert.equal(env.openCount, 1);
  assert.ok(env.openSession, 'paintSession 打开');
  assert.ok(env.classes.has('paint-editing'), 'body 带编辑态 class');
  assert.deepEqual(plain(env.opts.look), plain(env.store.get('me')), '传入基础 look 为当前侧');
  assert.ok(env.kb.some(([on, take]) => on && take), '桌面下把键盘焦点切到编辑器');
  h1.close();
  assert.equal(env.openSession, null, '关闭后 paintSession 清空');
  assert.equal(env.log.length, 0, '取消不写外观');
  assert.equal(env.netSends.length, 0, '取消不发网');
  assert.equal(env.store.get('me').seed, 1234, '取消后旧 seed 仍在');
  assert.ok(!env.store.get('me').paint, '取消后 store 无 paint');
  assert.ok(!env.classes.has('paint-editing'));
  assert.equal(env.kb[env.kb.length - 1][0], false, '关闭后释放键盘焦点');
  assert.equal(env.sandbox.felt, '', '关闭后 feel 状态失效以便重算穿透');

  // 2) paintui 确认的真实保存顺序：先 onSave(paint)，再 close()（内部触发 onClose）。
  const h2 = env.open();
  const saved = env.opts;
  saved.onSave(paint);
  assert.equal(env.log.length, 1, 'onSave 写一次外观');
  assert.equal(env.log[0].side, 'me');
  assert.equal(env.log[0].opts.immediate, true);
  same(env.store.get('me').paint, paint, 'store 已持久化 paint');
  assert.equal(env.store.get('me').seed, 1234, '保存手绘不清旧 seed');
  assert.equal(env.netSends.length, 2, '本机保存发送 look + coatPaint 两条');
  assert.equal(env.netSends[0].t, 'look');
  assert.equal(env.netSends[1].t, 'coatPaint');
  same(env.netSends[1].paint, paint);
  const sendsAfterSave = env.netSends.length;
  h2.close();
  assert.equal(env.log.length, 1, '随后的 onClose 不重复写外观');
  assert.equal(env.netSends.length, sendsAfterSave, '随后的 onClose 不重复发网');
  assert.equal(env.openSession, null, '关闭后 session 清空');
  assert.equal(env.kb[env.kb.length - 1][0], false, '保存退出同样恢复键盘/焦点状态');

  // 2b) 兼容反向顺序（先 close 后 onSave），且换一组新笔迹避免 lookSync 去重。
  const paint2 = { plain: false, marks: [[1, 2, 3, 4, 7, '#abcdef']] };
  const hAlt = env.open();
  const altOpts = env.opts;
  hAlt.close();
  assert.equal(env.log.length, 1);
  altOpts.onSave(paint2);
  assert.equal(env.log.length, 2);
  assert.equal(env.netSends.length, 4, '涂装变化不会被去重吞掉');
  same(env.netSends[3].paint, paint2);

  // 3) 重复 open 不会开两个面板；幂等 onClose 只清理一次。
  const h3 = env.open();
  const afterThird = env.openCount;
  assert.equal(env.open(), h3, '已在编辑时返回同一句柄');
  assert.equal(env.openCount, afterThird, '不重复调用 CatPaintEditor.open');
  h3.close();
  assert.equal(env.openSession, null);

  // 4) 编辑器抛错时回滚桌面/穿透状态。
  const env2 = editorEnv({ editor: { open() { throw new Error('boom'); } } });
  assert.equal(env2.open(), null);
  assert.equal(env2.openSession, null);
  assert.ok(!env2.classes.has('paint-editing'));
});

test('离线伙伴编辑途中对方联机：保存被放弃，不写本机也不发网', () => {
  const env = editorEnv();
  env.state.side = 'mate';
  env.store.set('mate', { base: 'sanhua' });
  env.open();
  assert.ok(env.opts, '打开离线伙伴的编辑器');
  env.state.peer = true; // 途中对方联机
  env.opts.onSave({ plain: true, marks: [] });
  assert.equal(env.log.length, 0, '未写外观');
  assert.equal(env.netSends.length, 0, '未发网');
  assert.ok(!env.store.get('mate').paint, '离线伙伴存档未被改动');
  assert.ok(env.hints.some((h) => h.includes('放弃')));
  // 未联机的正常保存仍写 mate 但不发网（applyLocalLook 只对 me 推送）
  env.state.peer = false;
  env.opts.onSave({ plain: false, marks: [[0, 1, 1, 1, 4, '#ff0000']] });
  assert.equal(env.log.length, 1);
  assert.equal(env.log[0].side, 'mate');
  assert.equal(env.netSends.length, 0, '离线伙伴本地编辑不外发');
});

test('重选标准款与恢复标准款：删 seed 保留手绘与配色，装槽后 coat 为标准/旧 seed', () => {
  const L = loadLooks();
  const store = A.createStore({ CatLooks: L, storage: fakeStorage() });
  const paint = { plain: false, marks: [[2, 0, 1, 0, 8, '#112233']] };
  store.set('me', { base: 'nainiu', seed: 4242, fur: '#efe9dc', paint });
  assert.equal(store.get('me').seed, 4242, '旧存档显式 seed 保留');

  const branch = sliceBetween("    if (b.id === 'look-standard') {", "    if (b.id === 'look-paint') {");
  const applied = [];
  const ctx = vm.createContext({
    b: { id: 'look-standard' }, side: 'me', lookSide: () => 'me', lookStore: store, A,
    applyLocalLook: (side, next, o) => { applied.push(plain(next)); store.set(side, next, true); },
    flashLookHint: () => {},
  });
  vm.runInContext('(function () {\n' + branch + '\n})()', ctx);
  assert.equal(applied.length, 1, '恢复标准款执行了一次');
  assert.equal(own(applied[0], 'seed'), false, '恢复标准款不带 seed');
  same(store.get('me').paint, paint, '恢复标准款保留手绘笔迹');
  assert.equal(store.get('me').fur, '#efe9dc', '恢复标准款保留自选配色');
  const shared = fakeStorage();
  A.createStore({ CatLooks: L, storage: shared }).set('me', { base: 'nainiu', seed: 99 });
  const reloaded = A.createStore({ CatLooks: L, storage: shared });
  assert.equal(reloaded.get('me').seed, 99, '重读存档后旧 seed 仍在');
  reloaded.set('me', { base: reloaded.get('me').base });
  assert.equal(own(A.createStore({ CatLooks: L, storage: shared }).get('me'), 'seed'), false, '清掉 seed 后重读不再出现');

  A.installSlot(L, 'custom-me', store.get('me'));
  assert.equal(L.coat('custom-me').seed, undefined, '无 seed 的 coat');
  assert.equal(L.coat('custom-me').standard, true, 'CatLooks 标记标准款 coat');

  store.set('me', { ...store.get('me'), seed: 77 });
  A.installSlot(L, 'custom-me', store.get('me'));
  assert.equal(L.coat('custom-me').seed, 77, '旧 seed 装槽保留');

  store.set('me', { base: 'nainiu' });
  assert.equal(own(store.get('me'), 'seed'), false);
  A.installSlot(L, 'custom-me', store.get('me'));
  assert.equal(L.coat('custom-me').standard, true, '重选标准款 coat 为标准');
  assert.equal(L.coat('custom-me').paint, undefined, '重选固定标准款不带旧笔迹');

  // syncLookEditor 的按钮可见性规则：只有带显式旧 seed 的花纹品种才给“恢复标准款”
  const syncFn = sliceBetween('  function syncLookEditor() {', '  function commitLookControl');
  assert.ok(syncFn.includes("$('look-standard').hidden = !(A.hasPatternSeed(cur.base) && A.isSeedInt(cur.seed));"), '恢复标准款按钮显隐规则');
});

test('清空后保存移除手绘层，纯底色空画稿仍保留', () => {
  const env = editorEnv();
  env.sandbox.applyLocalLook = (side, raw) => env.store.trySet(side, raw, true).ok;
  for (const plain of [true, false]) {
    const handle = env.open();
    assert.notEqual(env.opts.onSave({ plain, marks: [] }), false);
    handle.close();
    if (plain) same(env.store.get('me').paint, { plain: true, marks: [] });
    else assert.equal(env.store.get('me').paint, undefined);
  }
});

test('接收 t:coatPaint：关联校验、更新同槽位、换人/重连丢弃迟到涂装，指针保持本地', () => {
  const L = loadLooks();
  const store = A.createStore({ CatLooks: L, storage: fakeStorage() });
  const netSends = [];
  const applyLocalLook = localApplier(L, store, netSends, []);
  const paintA = { plain: false, marks: [[0, 3, 1, -2, 5, '#aa0000']] };
  applyLocalLook('me', { ...store.get('me'), paint: paintA }, { immediate: true });
  assert.ok(netSends.length >= 2, '发送 look + coatPaint');
  const lookMsg = netSends[netSends.length - 2], paintMsg = netSends[netSends.length - 1];
  assert.equal(lookMsg.t, 'look');
  assert.equal(paintMsg.t, 'coatPaint');
  assert.equal(own(lookMsg.appearance, 'paint'), false, 'look 报文不带 paint，涂装在 coatPaint 单独走');
  same(paintMsg.paint, paintA);
  assert.deepEqual(Object.keys(paintMsg).sort(), ['appearance', 'id', 'paint', 't'], 'coatPaint 报文无指针字段');

  let peerLook = null;
  // 与 main.js 的 look 分支一致：peerLook 替换后立刻 dress()（installSlot 不带旧涂装）
  const applyLook = (m) => { const parsed = A.parseRemoteLook(m, L); assert.ok(parsed); peerLook = plain(parsed.look); A.installSlot(L, 'custom-peer', peerLook); };
  const applyPaint = (m) => {
    const parsed = A.parseRemoteCoatPaint(m, peerLook, L);
    if (!parsed) return false;
    peerLook = { ...peerLook, paint: plain(parsed.paint) };
    A.installSlot(L, 'custom-peer', peerLook);
    return true;
  };
  applyLook(lookMsg);
  assert.equal(peerLook.paint, undefined);
  assert.equal(applyPaint(paintMsg), true, '匹配的涂装被接收');
  same(L.coat('custom-peer').paint, paintA, '对方槽位 coat 已带上涂装');

  const lookOther = A.makeLookMessage(A.normalizeAppearance({ base: 'mo', fur: '#101010' }, L), L);
  applyLook(lookOther);
  assert.equal(applyPaint(paintMsg), false, '基础外观不符的涂装被拒');
  assert.equal(L.coat('custom-peer').paint, undefined, '拒绝后不写入槽位');

  for (const t of ['join', 'leave', 'lost']) {
    const at = main.indexOf(`else if (m.t === '${t}')`);
    assert.ok(at > 0, `找到 ${t} 分支`);
    assert.ok(main.slice(at, at + 300).includes('peerLook = null'), `${t} 清空 peerLook`);
  }
  peerLook = null;
  assert.equal(applyPaint(paintMsg), false, 'peerLook 为空时丢弃涂装');

  applyLook(lookMsg);
  A.installSlot(L, 'custom-peer', peerLook);
  assert.equal(L.coat('custom-peer').paint, undefined, '新 look 无涂装时清掉槽位旧涂装');
  const paintB = { plain: false, marks: [[1, -1, 0, 2, 4, '#00aa55']] };
  const freshMsg = A.makeCoatPaintMessage(A.normalizeAppearance({ ...lookMsg.appearance, paint: paintB }, L), L);
  assert.equal(applyPaint(freshMsg), true);
  same(L.coat('custom-peer').paint, paintB);

  for (const k of Object.keys(paintMsg.appearance)) {
    assert.ok(['v', 'base', 'fur', 'accent', 'eye', 'body', 'pupil', 'fluff'].includes(k), `appearance 键白名单：${k}`);
  }
});

test('Mac 手绘期间定时续租 feel 租约（不依赖 rAF/原生消息），关闭与异常清理，编辑途中不交还键盘焦点', () => {
  // 假定时器：完全模拟 qa031 的 60×100ms 仿真步，主循环/原生光标消息一概不驱动。
  let nextId = 1;
  const timers = new Map();
  const feelCalls = [];
  let now = 0;
  const L = loadLooks();
  const store = A.createStore({ CatLooks: L, storage: fakeStorage() });
  const E = { open(o) { return { close() { o.onClose(); } }; } };
  const sandbox = {
    window: { CatPaintEditor: E },
    document: {
      body: { classList: { add() {}, remove() {} } },
      querySelector: () => ({ dataset: { tab: 'look' } }),
    },
    $: () => ({ disabled: false }),
    lookSide: () => 'me',
    flashLookHint: () => {},
    wish: { open: null }, closeMenu: () => {},
    press: null, letUp() {}, letGo() {}, endHand() {},
    cursorCtl: { sync() {} },
    DESK: true, MAC: true,
    desk: (kind, payload) => { if (kind === 'feel') feelCalls.push({ payload, at: now }); },
    keyboard: () => Promise.resolve(),
    sense: () => {},
    openSettings() {}, syncLookEditor() {}, showLooks() {},
    lookStore: store, applyLocalLook() {},
    felt: '', feltAt: 0, onMine: false, paintSession: null, paintLeaseTimer: null,
    performance: { now: () => now },
    setInterval: (fn, ms) => { const id = nextId++; timers.set(id, { fn, ms }); return id; },
    clearInterval: (id) => { timers.delete(id); },
    console: { error: () => {} },
  };
  vm.createContext(sandbox);
  vm.runInContext(sliceBetween('  function stopPaintFeelTimer() {', "  $('tab-look').addEventListener('click', (e) => {"), sandbox);

  const handle = vm.runInContext('openPaintEditor()', sandbox);
  assert.equal(vm.runInContext('paintSession !== null', sandbox), true);
  assert.equal(timers.size, 1, '编辑期间恰好一个续租定时器');
  const intervalMs = [...timers.values()][0].ms;
  assert.ok(intervalMs >= 200 && intervalMs <= 1000, '续租周期应明显小于 3s 的 HIT_TIMEOUT');

  // 60 步 × 100ms 仿真：不调用 sense()/frame()，只触发到期的定时器。
  const initial = feelCalls.length;
  for (let step = 1; step <= 60; step++) {
    now += 100;
    for (const t of [...timers.values()]) { if (now % intervalMs === 0 || step % 6 === 0) t.fn(); }
  }
  const renewed = feelCalls.slice(initial);
  assert.ok(renewed.length >= 8, '6 秒内应多次续租 feel，实际 ' + renewed.length);
  let prev = renewed[0].at;
  for (const c of renewed.slice(1)) {
    assert.ok(c.at - prev < 3000, '任意两次续租间隔必须 < 3s HIT_TIMEOUT');
    assert.deepEqual(plain(c.payload), { solid: true, own: null });
    prev = c.at;
  }

  handle.close();
  assert.equal(timers.size, 0, '关闭后定时器被清理');
  const afterClose = feelCalls.length;
  for (const t of timers.values()) t.fn();
  assert.equal(feelCalls.length, afterClose, '关闭后不再续租');
  assert.equal(vm.runInContext('paintLeaseTimer', sandbox), null);

  // 打开失败异常路径也要清掉定时器。
  sandbox.window.CatPaintEditor = { open() { throw new Error('boom'); } };
  sandbox.flashLookHint = () => {};
  vm.runInContext('openPaintEditor()', sandbox);
  assert.equal(timers.size, 0, '异常回滚后无残留定时器');
  assert.equal(vm.runInContext('paintLeaseTimer', sandbox), null);

  // keyboard(false) 守卫：编辑途中拒绝交还焦点，清空 paintSession 后允许释放。
  const focusCalls = [];
  const kbBox = { DESK: true, paintSession: {}, typed: true, typeTill: 0, desk: (k, p) => { focusCalls.push([k, p]); return Promise.resolve(); }, performance: { now: () => 0 } };
  vm.createContext(kbBox);
  vm.runInContext(sliceBetween('  function keyboard(on, take = false) {', '  function touching(dt) {'), kbBox);
  vm.runInContext('keyboard(false)', kbBox);
  assert.equal(focusCalls.length, 0, 'paintSession 期间 keyboard(false) 被拦截');
  vm.runInContext('paintSession = null; keyboard(false)', kbBox);
  assert.equal(focusCalls.length, 1, '清空 session 后可正常释放键盘焦点');

  // 非 Mac 桌面不需要租约定时器。
  const macLess = { DESK: true, MAC: false, paintLeaseTimer: null, clearInterval() {}, setInterval() { throw new Error('不应在非 Mac 设定时器'); } };
  vm.createContext(macLess);
  vm.runInContext(sliceBetween('  function stopPaintFeelTimer() {', '  // 手绘花色编辑器'), macLess);
  vm.runInContext('startPaintFeelTimer()', macLess);
  assert.equal(vm.runInContext('paintLeaseTimer', macLess), null, '非 Mac 平台不开续租定时器');
  void handle;
});
