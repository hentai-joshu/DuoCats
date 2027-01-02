'use strict';
// 0.4.2 外观页筛选 + 轻量静态缩略图：真实加载 CatLooks，并在最小 DOM 沙盒中执行 main.js 的筛选/缓存函数。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const html = read('index.html');
const css = read('src/style.css');
const main = read('src/main.js');

const CATS = ['mo', 'nuo', 'bai', 'nainiu', 'sanhua', 'lihua', 'lan', 'buou', 'xianluo', 'jubai'];
const DOGS = ['ha', 'sa', 'golden', 'dachshund', 'beagle'];
const NAMES = ['黑猫', '大橘', '白猫', '奶牛', '三花', '狸花', '蓝猫', '布偶', '暹罗', '橘白', '哈士奇', '萨摩耶', '金毛', '腊肠犬', '比格犬'];
const HAND_SLOTS = ['custom-me', 'custom-mate', 'custom-peer', 'custom-preview', 'custom-paint'];

function sliceBetween(src, start, end) {
  const a = src.indexOf(start);
  const b = src.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, `找不到切片区段：${start} … ${end}`);
  return src.slice(a, b);
}

function loadLooks() {
  const win = {};
  win.window = win;
  const ctx = vm.createContext({ window: win, Math, console });
  for (const f of ['src/cat-pose.js', 'src/looks.js']) vm.runInContext(read(f), ctx, { filename: f });
  return win.CatLooks;
}

// 只实现外观测试用到的 DOM 子集；保持无依赖，沿用现有测试的零依赖风格。
class FakeNode {
  constructor(tag = 'div') {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.dataset = {};
    this.attrs = {};
    this.className = '';
    this.hidden = false;
    this.textContent = '';
    this.width = 0;
    this.height = 0;
    this.isConnected = true;
    this.draws = [];
    this._ctx = null;
    this.title = '';
    this.classList = {
      contains: (c) => this.className.split(/\s+/).filter(Boolean).includes(c),
      toggle: (c, force) => {
        const list = this.className.split(/\s+/).filter(Boolean);
        const has = list.includes(c);
        const want = force === undefined ? !has : !!force;
        if (want && !has) list.push(c);
        if (!want && has) list.splice(list.indexOf(c), 1);
        this.className = list.join(' ');
        return want;
      },
    };
  }
  append(...nodes) {
    for (const n of nodes) {
      if (n.parentNode) n.parentNode.children = n.parentNode.children.filter((x) => x !== n);
      n.parentNode = this;
      this.children.push(n);
    }
  }
  replaceChildren(...nodes) {
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    this.append(...nodes);
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
    if (k === 'hidden') this.hidden = true;
    if (k === 'class') this.className = String(v);
  }
  getAttribute(k) { return Object.hasOwn(this.attrs, k) ? this.attrs[k] : null; }
  matches(sel) {
    return sel.split(',').some((raw) => {
      let s = raw.trim();
      if (!s) return false;
      const tag = (s.match(/^[a-zA-Z]+/) || [null])[0];
      if (tag && this.tagName !== tag.toUpperCase()) return false;
      s = s.replace(/^[a-zA-Z]+/, '');
      for (const m of s.matchAll(/\.([\w-]+)/g)) if (!this.classList.contains(m[1])) return false;
      s = s.replace(/\.[\w-]+/g, '');
      for (const m of s.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) {
        const name = m[1];
        if (name.startsWith('data-')) {
          const key = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          const val = this.dataset[key];
          if (val === undefined || (m[2] !== undefined && String(val) !== m[2])) return false;
        } else if (name === 'hidden') {
          if (!this.hidden) return false;
        } else {
          const val = this.getAttribute(name);
          if (val === null || (m[2] !== undefined && val !== m[2])) return false;
        }
      }
      return true;
    });
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => {
      for (const c of n.children) {
        if (c.matches(sel)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  closest(sel) {
    for (let n = this; n; n = n.parentNode) if (n.matches(sel)) return n;
    return null;
  }
  getContext(kind) {
    if (kind !== '2d') return null;
    if (!this._ctx) {
      this._ctx = {
        clearRect: () => {},
        drawImage: (...args) => { this.draws.push(args); },
      };
    }
    return this._ctx;
  }
}

test('品种清单：真实 CatLooks 提供 10 猫 + 5 犬，顺序和中文名与筛选契约一致', () => {
  const L = loadLooks();
  assert.deepEqual(Array.from(L.LIST, (q) => q.id), CATS.concat(DOGS));
  assert.deepEqual(Array.from(L.LIST, (q) => q.name), NAMES);
  assert.equal(L.LIST.filter((q) => L.dog(q.id)).length, 5);
  assert.equal(L.LIST.filter((q) => !L.dog(q.id)).length, 10);
  for (const q of L.LIST) assert.equal(q.kind, DOGS.includes(q.id) ? 'dog' : 'cat');
  assert.deepEqual(Array.from(L.SLOTS), HAND_SLOTS, '手绘槽仍只有原来的五个');
});

test('index.html/style.css：筛选条可访问、空预设可断言、许可版本更新到 0.4.2', () => {
  const start = html.indexOf('<div id="look-filters"');
  const end = html.indexOf('</div>', start);
  assert.ok(start >= 0 && end > start, '有筛选条容器');
  const block = html.slice(start, end);
  assert.match(block, /role="group"/);
  assert.match(block, /aria-label="筛选宠物"/);
  assert.match(block, /aria-controls="look-breeds look-presets"/);
  const buttons = Array.from(block.matchAll(/<button[^>]*data-look-filter="([^"]+)"([^>]*)>([^<]+)<\/button>/g));
  assert.deepEqual(buttons.map((m) => m[1]), ['all', 'cat', 'dog', 'mine']);
  assert.deepEqual(buttons.map((m) => m[3]), ['全部', '猫咪', '狗狗', '我的预设']);
  assert.match(buttons[0][2], /aria-pressed="true"/);
  for (const m of buttons.slice(1)) assert.match(m[2], /aria-pressed="false"/);
  assert.ok(html.includes('id="look-filters"') && html.includes('id="look-breeds"') && html.includes('id="look-presets"'));
  assert.match(html, /<p class="look-presets-empty" role="status">还没有本地预设<\/p>/);
  assert.match(html, /<details class="local-info" id="licenses"><summary>双猫个人版 0\.4\.2 · 许可与署名<\/summary>/);
  assert.ok(!html.includes('双猫个人版 0.4.1'), '许可摘要不再停留在 0.4.1');
  assert.match(main, /双猫 0\.4\.2 · /, '连接诊断版本同步到 0.4.2');
  assert.match(css, /#tab-look \.look-filters \{ display: grid;/);
  assert.match(css, /#tab-look \.look-filters button\[aria-pressed="true"\]/);
  assert.match(css, /#tab-look \.look-breed-thumb \{/);
  assert.match(css, /#tab-look \.look-preset-thumb \{/);
  assert.match(css, /#tab-look \.look-preset-item\.is-active/);
  assert.match(css, /#tab-look \.look-presets-empty \{/);
  assert.ok(html.includes('<div id="look-presets" class="look-presets" role="group" aria-label="本地外观预设">'));
});

test('main.js：文案动态计数，缩略图只有一个实例、一个专用槽，且挂在主循环按帧推进', () => {
  assert.ok(!main.includes('10 种猫 + 2 种犬可选'), '不再写死旧数量');
  assert.ok(!main.includes('外观页：12 品种'), '不再写死旧品种数量');
  assert.ok(main.includes('${catN} 种猫 + ${dogN} 种犬可选，更多颜色与体型请到「外观」页'));
  const loopLine = "if (wish.open === 'set' && !$('tab-look').hidden) pumpLookThumbs();";
  const loopAt = main.indexOf(loopLine);
  assert.ok(loopAt >= 0, '主循环每帧至多推进一步缩略图队列');
  assert.ok(loopAt < main.indexOf("if (!paintSession && wish.open === 'set' && !$('tab-look').hidden) { try { drawLookPreview(); } catch {} }"), '先推进缩略图，再画实时预览');
  const state = sliceBetween(main, "  const LOOK_THUMB_SLOT = 'custom-lookthumb';", '  buildLookBreeds();');
  const fns = sliceBetween(main, '  function ensureLookThumbRenderer() {', '  function refreshPresetActive() {');
  assert.equal((state + fns).split('CatRender.create(').length - 1, 1, '只创建一个离屏渲染器');
  assert.ok(fns.includes('lookThumbs.queue.shift()'), '每帧只从队列取一个任务');
  assert.ok(fns.includes("lookThumbs.mode = usedGl ? 'webgl' : '2d';"), '保留真实 WebGL / 2D 降级状态');
  assert.ok(fns.includes('lookThumbs.cache.set(task.key, copy)'), '成品存入静态缓存');
  assert.ok(fns.includes('L.install(LOOK_THUMB_SLOT, bare)'), '预设只用独立槽重建coat与体型');
  for (const slot of HAND_SLOTS) {
    assert.ok(!state.includes(`'${slot}'`) && !fns.includes(`'${slot}'`), `缩略图不触碰手绘槽 ${slot}`);
  }
  assert.ok(!fns.includes('lookSync') && !fns.includes('net.send') && !fns.includes('installSlot'), '缩略图不接入同步');
  assert.match(main, /get thumbs\(\) \{ return \{ instance: lookThumbs\.instances, mode: lookThumbs\.mode, generated: lookThumbs\.generated, pending: lookThumbs\.queue\.length, failed: lookThumbs\.failed, cached: lookThumbs\.cache\.size/);
});

test('筛选函数：15 品种真实 DOM 节点、全部/猫咪/狗狗/我的预设切换与计数', () => {
  const L = loadLooks();
  const nodes = {
    'look-breeds': new FakeNode('div'),
    'look-filters': new FakeNode('div'),
    'look-presets': new FakeNode('div'),
    'tab-look': new FakeNode('section'),
  };
  for (const f of ['all', 'cat', 'dog', 'mine']) {
    const b = new FakeNode('button');
    b.dataset.lookFilter = f;
    b.setAttribute('aria-pressed', f === 'all' ? 'true' : 'false');
    nodes['look-filters'].append(b);
  }
  let presets = [];
  const calls = { queue: 0, hints: [] };
  const ctx = vm.createContext({
    window: {},
    document: { createElement: (tag) => new FakeNode(tag) },
    $: (id) => nodes[id] || null,
    L,
    lookStore: { listPresets: () => presets },
    LOOK_FILTERS: ['all', 'cat', 'dog', 'mine'],
    lookFilter: 'all',
    queueLookThumbs: () => { calls.queue += 1; },
    flashLookHint: (text) => { calls.hints.push(text); },
    console,
  });
  vm.runInContext(sliceBetween(main, '  function buildLookBreeds() {', '  function ensureLookThumbRenderer() {'), ctx);
  vm.runInContext('buildLookBreeds(); syncLookFilterUI();', ctx);

  const breeds = nodes['look-breeds'].children;
  assert.equal(breeds.length, 15);
  assert.deepEqual(breeds.map((b) => b.dataset.breed), CATS.concat(DOGS));
  assert.deepEqual(breeds.map((b) => b.dataset.kind), CATS.map(() => 'cat').concat(DOGS.map(() => 'dog')));
  assert.deepEqual(breeds.map((b) => b.dataset.species), breeds.map((b) => b.dataset.kind));
  breeds.forEach((b, i) => {
    const thumb = b.querySelector('canvas.look-breed-thumb');
    assert.ok(thumb, `${b.dataset.breed} 有静态缩略图画布`);
    assert.equal(thumb.width, 96);
    assert.equal(thumb.height, 96);
    assert.equal(thumb.getAttribute('aria-hidden'), 'true');
    assert.equal(b.querySelector('.look-breed-name').textContent, NAMES[i]);
  });
  const filterButtons = nodes['look-filters'].children;
  assert.deepEqual(filterButtons.map((b) => b.getAttribute('aria-pressed')), ['true', 'false', 'false', 'false']);
  assert.match(filterButtons[0].title, /全部（15 种）/);
  assert.equal(breeds.filter((b) => !b.hidden).length, 15);
  assert.equal(nodes['look-breeds'].hidden, false);
  assert.equal(nodes['look-presets'].hidden, false);

  vm.runInContext("setLookFilter('cat')", ctx);
  assert.equal(calls.hints.at(-1), '已筛选：猫咪（10 种）');
  assert.equal(breeds.filter((b) => !b.hidden).length, 10);
  assert.ok(breeds.filter((b) => !b.hidden).every((b) => b.dataset.kind === 'cat'));
  assert.deepEqual(filterButtons.map((b) => b.getAttribute('aria-pressed')), ['false', 'true', 'false', 'false']);
  assert.equal(calls.queue, 1);

  vm.runInContext("setLookFilter('dog')", ctx);
  assert.equal(calls.hints.at(-1), '已筛选：狗狗（5 种）');
  assert.equal(breeds.filter((b) => !b.hidden).length, 5);
  assert.ok(breeds.filter((b) => !b.hidden).every((b) => b.dataset.kind === 'dog'));
  assert.deepEqual(filterButtons.map((b) => b.getAttribute('aria-pressed')), ['false', 'false', 'true', 'false']);

  presets = [{ id: 'p1' }, { id: 'p2' }];
  vm.runInContext("syncLookFilterUI(); setLookFilter('mine')", ctx);
  assert.ok(calls.hints.at(-1).startsWith('已筛选：我的预设（2 个，仅保存在本机）'));
  assert.equal(nodes['look-breeds'].hidden, true, '我的预设隐藏品种网格');
  assert.ok(breeds.every((b) => b.hidden));
  assert.equal(nodes['look-presets'].hidden, false);
  assert.deepEqual(filterButtons.map((b) => b.getAttribute('aria-pressed')), ['false', 'false', 'false', 'true']);
  assert.match(filterButtons[3].title, /我的预设（2 个）/);
  assert.equal(calls.queue, 3, '猫咪、狗狗、我的预设三次有效切换各触发一次按需入队');

  vm.runInContext("setLookFilter('all')", ctx);
  assert.equal(nodes['look-breeds'].hidden, false);
  assert.equal(breeds.filter((b) => !b.hidden).length, 15);
  assert.equal(calls.hints.at(-1), '显示全部 15 种宠物（10 种猫 + 5 种犬）');
  const beforeHints = calls.hints.length;
  vm.runInContext("setLookFilter('nonsense')", ctx);
  assert.equal(calls.hints.length, beforeHints, '未知筛选值不生效');
});

function thumbEnv(opts = {}) {
  const L = loadLooks();
  const nodes = {
    'look-breeds': new FakeNode('div'),
    'look-presets': new FakeNode('div'),
    'tab-look': new FakeNode('section'),
    'settings': new FakeNode('form'),
  };
  for (const q of L.LIST) {
    const b = new FakeNode('button');
    b.dataset.breed = q.id;
    b.dataset.kind = L.dog(q.id) ? 'dog' : 'cat';
    const c = new FakeNode('canvas');
    c.className = 'look-breed-thumb';
    c.width = c.height = 96;
    b.append(c);
    nodes['look-breeds'].append(b);
  }
  const row = new FakeNode('div');
  row.className = 'look-preset-item';
  row.dataset.presetId = 'p1';
  const pc = new FakeNode('canvas');
  pc.className = 'look-preset-thumb';
  pc.width = pc.height = 72;
  row.append(pc);
  nodes['look-presets'].append(row);

  const presetLook = { ...L.normalize('golden'), fur: '#aabbcc' };
  let useGl = true;
  const created = [];
  const renderer = {
    coats: [], renders: 0,
    coat(c) { this.coats.push(c); },
    render() { this.renders += 1; return useGl; },
  };
  const CatRender = {
    create(canvas, who) {
      if (opts.throwCreate) throw new Error('WebGL2 unavailable');
      created.push({ canvas, who });
      return renderer;
    },
  };
  const P = { SIT: { pose: 'sit' }, solve(pose, amp, build) { return { pose, amp, build }; } };
  const ctx = vm.createContext({
    window: { CatRender },
    document: { createElement: (tag) => new FakeNode(tag) },
    $: (id) => nodes[id] || null,
    L, P, console, Map,
    wish: { open: 'set' },
    paintSession: null,
    VIEW: { left: -70, up: -70, right: 70, down: 80 },
  });
  const state = sliceBetween(main, "  let lookFilter = 'all';", '  buildLookBreeds();');
  const fns = sliceBetween(main, '  function ensureLookThumbRenderer() {', '  function refreshPresetActive() {');
  vm.runInContext(state + '\n' + fns + `
    lookPresetLooks.set('p1', ${JSON.stringify(presetLook)});
    function __filter(f) { lookFilter = f; }
    function __snap() {
      return { queue: lookThumbs.queue.length, generated: lookThumbs.generated, failed: lookThumbs.failed,
        instances: lookThumbs.instances, mode: lookThumbs.mode, cache: lookThumbs.cache.size,
        failedHard: lookThumbs.failedHard };
    }
    function __visible() { return lookThumbs; }
    function __drop(key) { lookThumbs.cache.delete(key); }
  `, ctx);
  return {
    L, nodes, created, renderer, ctx,
    setUseGl(v) { useGl = v; },
    queues: () => ({ ...vm.runInContext('__snap()', ctx) }),
    setFilter: (f) => vm.runInContext(`__filter(${JSON.stringify(f)})`, ctx),
    queue: () => vm.runInContext('queueLookThumbs()', ctx),
    pump: () => vm.runInContext('pumpLookThumbs()', ctx),
    drop: (key) => vm.runInContext(`__drop(${JSON.stringify(key)})`, ctx),
    breeds: () => nodes['look-breeds'].children,
    presetCanvas: () => nodes['look-presets'].querySelector('canvas.look-preset-thumb'),
    beforeSlots() {
      return HAND_SLOTS.map((s) => [s, L.of(s).rev, JSON.stringify(L.params(s))]);
    },
  };
}

test('缩略图：按需入队、每帧一张、单实例缓存复用、2D 降级，且完全不动五个手绘槽', () => {
  const env = thumbEnv();
  const before = env.beforeSlots();
  const breeds = env.breeds();
  for (const b of breeds) if (b.dataset.kind === 'dog') b.hidden = true;
  env.queue();
  assert.deepEqual(env.queues(), { queue: 11, generated: 0, failed: 0, instances: 0, mode: 'idle', cache: 0, failedHard: false }, '只给当前可见的 10 猫 + 1 预设入队');
  for (const b of breeds) b.hidden = false;
  env.queue();
  assert.equal(env.queues().queue, 16, '切回全部后补入 5 犬，不重复排队');

  env.pump();
  let snap = env.queues();
  assert.equal(snap.generated, 1, '一帧只生成一张');
  assert.equal(snap.queue, 15);
  assert.equal(snap.instances, 1);
  assert.equal(snap.mode, 'webgl');
  assert.equal(env.created.length, 1);
  assert.equal(env.created[0].who, 'mo', '离屏渲染器不以手绘槽初始化');
  const firstCanvas = breeds[0].querySelector('canvas.look-breed-thumb');
  assert.equal(firstCanvas.dataset.thumbKey, 'breed:mo');
  assert.equal(firstCanvas.dataset.thumbState, 'webgl');
  assert.ok(firstCanvas.draws.length >= 1, '静态图已画进可见画布');

  for (let i = 0; i < 15; i++) env.pump();
  snap = env.queues();
  assert.equal(snap.generated, 16);
  assert.equal(snap.queue, 0);
  assert.equal(snap.instances, 1, '16 张缩略图仍只用一个 WebGL 渲染器实例');
  assert.equal(env.created.length, 1);
  assert.equal(env.renderer.renders, 16);
  assert.equal(snap.cache, 16);
  for (const b of breeds) assert.equal(b.querySelector('canvas.look-breed-thumb').dataset.thumbKey, 'breed:' + b.dataset.breed);
  const pc = env.presetCanvas();
  assert.equal(pc.dataset.thumbKey, 'preset:p1');
  assert.ok(env.renderer.coats.some((c) => c.fur === '#aabbcc'), '预设缩略图使用预设配色');

  // 再渲染同一张只从缓存贴图，不新建也不重算。
  const mo = firstCanvas;
  delete mo.dataset.thumbKey;
  const rendersBefore = env.renderer.renders;
  env.queue();
  assert.equal(mo.dataset.thumbKey, 'breed:mo');
  assert.equal(mo.dataset.thumbState, 'cache');
  assert.equal(env.renderer.renders, rendersBefore, '缓存命中零渲染');
  assert.equal(env.queues().queue, 0);
  assert.equal(env.created.length, 1);

  // WebGL 不可用/丢失时回退到 CatRender 的 2D 画法，仍生成可用静态图。
  env.setUseGl(false);
  env.drop('breed:nuo');
  const nuo = breeds[1].querySelector('canvas.look-breed-thumb');
  delete nuo.dataset.thumbKey;
  env.queue();
  env.pump();
  snap = env.queues();
  assert.equal(snap.mode, '2d');
  assert.equal(nuo.dataset.thumbState, '2d');
  assert.equal(nuo.dataset.thumbKey, 'breed:nuo');
  assert.equal(env.renderer.renders, rendersBefore + 1);
  assert.equal(env.created.length, 1, '降级仍复用同一实例');

  // 我的预设：不给隐藏的品种排队，只处理预设行。
  env.setUseGl(true);
  env.setFilter('mine');
  env.drop('preset:p1');
  delete pc.dataset.thumbKey;
  env.queue();
  assert.equal(env.queues().queue, 1, 'mine 筛选下只排队预设缩略图');
  env.pump();
  assert.equal(pc.dataset.thumbKey, 'preset:p1');
  assert.equal(env.queues().queue, 0);

  assert.deepEqual(env.beforeSlots(), before, 'custom-me/mate/peer/preview/paint 的参数与版本完全没变');
  assert.ok(env.L.has('custom-lookthumb'), '专用缩略图槽独立存在');
  assert.deepEqual(Array.from(env.L.SLOTS), HAND_SLOTS, '公开手绘槽列表不变');
});

test('缩略图：渲染器创建失败时优雅降级为无图按钮，不抛错也不堵队列', () => {
  const env = thumbEnv({ throwCreate: true });
  env.queue();
  assert.equal(env.queues().queue, 16);
  assert.doesNotThrow(() => env.pump());
  const snap = env.queues();
  assert.equal(snap.failedHard, true);
  assert.equal(snap.failed, 1);
  assert.equal(snap.instances, 0);
  assert.equal(snap.queue, 0, '失败后清空待办，不占帧循环');
  assert.equal(env.created.length, 0);
  const firstCanvas = env.breeds()[0].querySelector('canvas.look-breed-thumb');
  assert.equal(firstCanvas.dataset.thumbState, 'failed');
  assert.equal(firstCanvas.dataset.thumbKey, undefined);
  env.queue();
  assert.equal(env.queues().queue, 0, '硬失败后不再反复排队');
});
