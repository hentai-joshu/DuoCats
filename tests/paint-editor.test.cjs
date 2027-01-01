'use strict';
// The editor's panel needs a real DOM, so these tests exercise the data layer that open() is built on:
// mark normalisation, the continuous-stroke sampler and the undo/redo document. Both are exposed on
// window.CatPaintEditor._core precisely so they can be loaded head-less through vm.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const HEX_RE = /^#[0-9a-f]{6}$/;

// The editor is loaded into a vm realm, so the arrays and objects it hands back carry another
// realm's prototypes and strict deep-equality rejects them. Round-trip through JSON before comparing
// structure: everything compared here is plain data (numbers, strings, booleans, arrays).
function plain(v) { return JSON.parse(JSON.stringify(v)); }
function same(actual, expected, msg) { assert.deepEqual(plain(actual), plain(expected), msg || 'structures differ'); }

function loadEditorWith(sandbox) {
  const win = {};
  const ctx = vm.createContext(Object.assign({ window: win, Math }, sandbox || {}));
  vm.runInContext(fs.readFileSync(path.join(root, 'src/paint-editor.js'), 'utf8'), ctx, { filename: 'src/paint-editor.js' });
  return win.CatPaintEditor;
}
function loadEditor() { return loadEditorWith(); }

const E = loadEditor();
const CORE = E._core;
const { PARTS, COORD, MIN_RADIUS, MAX_RADIUS, SLOT, ERASE } = CORE.LIMITS;

// ---------------------------------------------------------------- public shape

test('exports open() plus the DOM-free core, with no editor mark cap', () => {
  assert.equal(typeof E.open, 'function');
  assert.equal(typeof CORE, 'object');
  for (const fn of ['createDoc', 'normalizeMark', 'strokePoints']) assert.equal(typeof CORE[fn], 'function');

  assert.equal(CORE.LIMITS.MAX_MARKS, undefined);
  assert.equal(PARTS, 7);
  assert.equal(COORD, 256);
  assert.equal(MIN_RADIUS, 1);
  assert.equal(MAX_RADIUS, 32);
  assert.equal(SLOT, 'custom-paint');
  assert.equal(ERASE, 'erase');
});

test('SWATCHES is a dozen unique lowercase hex colours', () => {
  assert.equal(CORE.SWATCHES.length, 12);
  for (const c of CORE.SWATCHES) assert.match(c, HEX_RE);
  assert.equal(new Set(CORE.SWATCHES).size, 12);
});

// ------------------------------------------------------------ normaliseMark

test('normalizeMark keeps a well-formed mark untouched', () => {
  same(CORE.normalizeMark([2, 1.25, -3.5, 7, 4, '#cf2b37']), [2, 1.25, -3.5, 7, 4, '#cf2b37']);
  // erase is a literal colour value, not a hex string
  same(CORE.normalizeMark([6, 0, 0, 0, 2, 'erase']), [6, 0, 0, 0, 2, 'erase']);
});

test('normalizeMark accepts the object form and lowercases colours', () => {
  same(CORE.normalizeMark({ part: 1, x: 0, y: 2, z: 3, radius: 5, color: '#E8792F' }), [1, 0, 2, 3, 5, '#e8792f']);
  same(CORE.normalizeMark([0, 0, 0, 0, 1, ' ERASE ']), [0, 0, 0, 0, 1, 'erase']);
});

test('normalizeMark clamps part, coordinates and radius into the renderer contract', () => {
  assert.equal(CORE.normalizeMark([9, 0, 0, 0, 4, '#ffffff'])[0], PARTS - 1);
  assert.equal(CORE.normalizeMark([-3, 0, 0, 0, 4, '#ffffff'])[0], 0);
  assert.equal(CORE.normalizeMark([3.7, 0, 0, 0, 4, '#ffffff'])[0], 4);

  const far = CORE.normalizeMark([0, 999, -999, 1000, 4, '#ffffff']);
  same([far[1], far[2], far[3]], [COORD, -COORD, COORD]);

  assert.equal(CORE.normalizeMark([0, 0, 0, 0, 0, '#ffffff'])[4], MIN_RADIUS);
  assert.equal(CORE.normalizeMark([0, 0, 0, 0, 999, '#ffffff'])[4], MAX_RADIUS);
});

test('normalizeMark rounds to two decimals so pick() floats stay small', () => {
  same(CORE.normalizeMark([0, 1.23456, -2.98765, 0.005, 4.444, '#ffffff']), [0, 1.23, -2.99, 0.01, 4.44, '#ffffff']);
});

test('normalizeMark rejects garbage instead of guessing', () => {
  const bad = [
    null,
    undefined,
    [],
    [0, 1, 2, 3, 4],
    [0, NaN, 0, 0, 4, '#ffffff'],
    [0, 0, Infinity, 0, 4, '#ffffff'],
    [0, 0, 0, 0, 4, '#fff'],
    [0, 0, 0, 0, 4, 'red'],
    [0, 0, 0, 0, 4, null],
    ['x', 0, 0, 0, 4, '#ffffff'],
    [0, 0, 0, 0, 'wide', '#ffffff']
  ];
  for (const m of bad) assert.equal(CORE.normalizeMark(m), null, 'rejects ' + JSON.stringify(m));
});

// ------------------------------------------------------------ strokePoints

test('strokePoints fills a drag with evenly spaced dabs that end on the target', () => {
  const from = [0, 0, 0, 0];
  const to = [0, 10, 0, 0];
  const pts = CORE.strokePoints(from, to, 4);
  assert.equal(pts.length, 5);
  same(pts[pts.length - 1], [0, 10, 0, 0]);
  for (let i = 1; i < pts.length; i++) {
    assert.ok(Math.abs(pts[i][1] - pts[i - 1][1] - 2) < 1e-9, 'even spacing');
  }
  for (const p of pts) same([p[0], p[2], p[3]], [0, 0, 0], 'only the x of the body axis moves');
});

test('strokePoints respects the remaining budget without exceeding it', () => {
  const pts = CORE.strokePoints([0, 0, 0, 0], [0, 40, 0, 0], 4, 3);
  assert.equal(pts.length, 3);
  same(pts[pts.length - 1], [0, 40, 0, 0]);
});

test('strokePoints draws nothing for a stalled pointer, a spent budget or missing ends', () => {
  same(CORE.strokePoints([0, 1, 1, 1], [0, 1.1, 1, 1], 4), []);
  same(CORE.strokePoints([0, 0, 0, 0], [0, 9, 0, 0], 4, 0), []);
  same(CORE.strokePoints(null, [0, 9, 0, 0], 4), []);
  same(CORE.strokePoints([0, 0, 0, 0], null, 4), []);
});

test('a finer brush packs more dabs into the same distance', () => {
  const wide = CORE.strokePoints([0, 0, 0, 0], [0, 20, 0, 0], 16).length;
  const thin = CORE.strokePoints([0, 0, 0, 0], [0, 20, 0, 0], 2).length;
  assert.ok(thin > wide, 'thin ' + thin + ' > wide ' + wide);
});

test('strokePoints samples a real long line to 5000 points without a cap', () => {
  const pts = CORE.strokePoints([0, 0, 0, 0], [0, 4500, 0, 0], 1);
  assert.equal(pts.length, 5000);
  same(pts[pts.length - 1], [0, 4500, 0, 0]);
  for (let i = 1; i < pts.length; i++) {
    assert.ok(Math.abs(pts[i][1] - pts[i - 1][1] - 0.9) < 1e-9, 'even spacing at point ' + i);
  }
});

// --------------------------------------------------------------- the document

test('createDoc starts empty, unpainted and with history disabled', () => {
  const doc = CORE.createDoc({});
  assert.equal(doc.count(), 0);
  assert.equal(doc.room(), Infinity);
  assert.equal(doc.plain(), false);
  assert.equal(doc.canUndo(), false);
  assert.equal(doc.canRedo(), false);
  assert.equal(doc.toPaint(), null, 'an empty non-plain draft serializes as no paint overlay');
});

test('add() normalises, counts and accepts more than 5000 points', () => {
  const doc = CORE.createDoc({});
  assert.equal(doc.add([0, 0, 0, 0, 4, '#cf2b37']), true);
  assert.equal(doc.add('nonsense'), false);
  assert.equal(doc.count(), 1);

  for (let i = 0; i < 5000; i++) assert.equal(doc.add([1, (i % 513) - 256, 0, 0, 2, '#ffffff']), true);
  assert.equal(doc.count(), 5001);
  assert.equal(doc.room(), Infinity);
  assert.equal(doc.add([1, 0, 0, 0, 2, '#ffffff']), true, 'there is no hard cap');
  assert.equal(doc.count(), 5002);
});

test('toPaint hands out a copy the caller may keep or mutate', () => {
  const doc = CORE.createDoc({});
  doc.add([2, 1, 2, 3, 4, '#cf2b37']);
  const paint = doc.toPaint();
  same(paint, { plain: false, marks: [[2, 1, 2, 3, 4, '#cf2b37']] });
  paint.marks[0][1] = 99;
  paint.marks.push([0, 0, 0, 0, 1, '#000000']);
  same(doc.toPaint(), { plain: false, marks: [[2, 1, 2, 3, 4, '#cf2b37']] });
});

test('toPaint() returns null after clearing non-plain marks, so save can remove paint', () => {
  const doc = CORE.createDoc({ marks: [[2, 1, 2, 3, 4, '#cf2b37']] });
  assert.equal(doc.clear(), true);
  assert.equal(doc.toPaint(), null);
  assert.equal(doc.undo(), true);
  assert.equal(doc.toPaint().marks.length, 1);
  assert.equal(doc.redo(), true);
  assert.equal(doc.toPaint(), null);
});

test('one stroke is one undo step, and redo replays it', () => {
  const doc = CORE.createDoc({});
  doc.begin();
  doc.add([0, 0, 0, 0, 4, '#cf2b37']);
  doc.add([0, 1, 0, 0, 4, '#cf2b37']);
  doc.add([0, 2, 0, 0, 4, '#cf2b37']);
  assert.equal(doc.end(), true);
  assert.equal(doc.canUndo(), true);
  assert.equal(doc.canRedo(), false);
  assert.equal(doc.count(), 3);

  assert.equal(doc.undo(), true);
  assert.equal(doc.count(), 0);
  assert.equal(doc.canRedo(), true);

  assert.equal(doc.redo(), true);
  assert.equal(doc.count(), 3);
  same(doc.toPaint().marks[2], [0, 2, 0, 0, 4, '#cf2b37']);
});

test('a 5000-point stroke undoes/redoes as one edit without a full-document snapshot', () => {
  const sliceCalls = [];
  const sandbox = { sliceCalls };
  const win = {};
  const ctx = vm.createContext(Object.assign({ window: win, Math }, sandbox));
  vm.runInContext([
    '(() => {',
    '  const slice = Array.prototype.slice;',
    '  Array.prototype.slice = function (...args) {',
    '    sliceCalls.push({ start: args[0] === undefined ? 0 : args[0], end: args[1] === undefined ? this.length : args[1], length: this.length });',
    '    return slice.apply(this, args);',
    '  };',
    '})();'
  ].join('\n'), ctx);
  vm.runInContext(fs.readFileSync(path.join(root, 'src/paint-editor.js'), 'utf8'), ctx, { filename: 'src/paint-editor.js' });
  const doc = win.CatPaintEditor._core.createDoc({ marks: [[0, 0, 0, 0, 4, '#cf2b37']] });

  sliceCalls.length = 0;
  doc.begin();
  for (let i = 0; i < 5000; i++) doc.add([1, (i % 513) - 256, 1, 0, 1, '#ffffff']);
  assert.equal(doc.end(), true);
  assert.equal(doc.count(), 5001);
  assert.equal(sliceCalls.length, 1, 'end records only the new points once');
  assert.equal(sliceCalls[0].start, 1);
  assert.equal(sliceCalls[0].end, 5001);
  assert.equal(sliceCalls[0].length, 5001, 'no full 5001-mark snapshot was sliced');

  const firstRef = doc.marks()[0];
  sliceCalls.length = 0;
  assert.equal(doc.undo(), true);
  assert.equal(doc.count(), 1);
  assert.equal(doc.redo(), true);
  assert.equal(doc.count(), 5001);
  assert.equal(sliceCalls.length, 0, 'undo/redo do not slice the whole document');
  assert.equal(doc.marks()[0], firstRef, 'history reuses immutable marks instead of deep-cloning them');
});

test('a stroke that painted nothing leaves no history entry', () => {
  const doc = CORE.createDoc({});
  doc.add([0, 0, 0, 0, 4, '#cf2b37']);
  doc.begin();
  assert.equal(doc.end(), false);
  assert.equal(doc.canUndo(), false);
  assert.equal(doc.undo(), false);
  assert.equal(doc.end(), false, 'end() without begin() is a no-op');
});

test('a new stroke clears the redo branch', () => {
  const doc = CORE.createDoc({});
  doc.begin();
  doc.add([0, 0, 0, 0, 4, '#cf2b37']);
  doc.end();
  doc.undo();
  assert.equal(doc.canRedo(), true);

  doc.begin();
  doc.add([1, 0, 0, 0, 4, '#ffffff']);
  doc.end();
  assert.equal(doc.canRedo(), false);
  assert.equal(doc.redo(), false);
});

test('undo history is bounded so long sessions stay cheap', () => {
  const doc = CORE.createDoc({});
  for (let i = 0; i < 80; i++) {
    doc.begin();
    doc.add([0, i, 0, 0, 1, '#cf2b37']);
    doc.end();
  }
  let steps = 0;
  while (doc.undo()) steps++;
  assert.ok(steps > 0 && steps < 80, 'history is capped, got ' + steps);
});

test('clear() wipes the marks and is itself undoable', () => {
  const doc = CORE.createDoc({});
  doc.begin();
  doc.add([0, 0, 0, 0, 4, '#cf2b37']);
  doc.add([1, 0, 0, 0, 4, '#cf2b37']);
  doc.end();

  assert.equal(doc.clear(), true);
  assert.equal(doc.count(), 0);
  assert.equal(doc.clear(), false, 'clearing an empty canvas does nothing');

  assert.equal(doc.undo(), true);
  assert.equal(doc.count(), 2);
  assert.equal(doc.redo(), true);
  assert.equal(doc.count(), 0);
  assert.equal(doc.undo(), true);
  assert.equal(doc.count(), 2, 'repeated clear/undo/redo cycles keep the marks intact');
});

test('plain is a document flag carried into toPaint()', () => {
  const doc = CORE.createDoc({ plain: true });
  assert.equal(doc.plain(), true);
  same(doc.toPaint(), { plain: true, marks: [] });
  doc.setPlain(false);
  assert.equal(doc.plain(), false);
  assert.equal(doc.toPaint(), null);
  doc.setPlain(1);
  assert.equal(doc.toPaint().plain, true);
});

test('version() advances on every mutation so the renderer can diff cheaply', () => {
  const doc = CORE.createDoc({});
  const v0 = doc.version();
  doc.begin();
  doc.add([0, 0, 0, 0, 4, '#cf2b37']);
  doc.end();
  const v1 = doc.version();
  assert.ok(v1 > v0);
  doc.undo();
  assert.ok(doc.version() > v1);
  doc.redo();
  assert.ok(doc.version() > v1);
  doc.setPlain(true);
  assert.ok(doc.version() > v1);
});

test('createDoc seeds marks and plain from an existing paint without making them undoable', () => {
  const doc = CORE.createDoc({
    plain: true,
    marks: [[0, 1, 2, 3, 6, '#CF2B37'], [6, -1, -2, -3, 40, 'erase'], [9, 0, 0, 0, 4, '#123456']]
  });
  same(doc.toPaint(), {
    plain: true,
    // out-of-range numbers are clamped (part 9 -> 6, radius 40 -> 32), not dropped
    marks: [[0, 1, 2, 3, 6, '#cf2b37'], [6, -1, -2, -3, 32, 'erase'], [6, 0, 0, 0, 4, '#123456']]
  });
  assert.equal(doc.count(), 3);
  assert.equal(doc.canUndo(), false);
  assert.equal(doc.undo(), false);
  assert.equal(doc.toPaint().marks.length, 3);
});

test('createDoc seeding accepts more than 5000 marks without a cap', () => {
  const many = [];
  for (let i = 0; i < 5000; i++) many.push([i % PARTS, (i % 513) - 256, 0, 0, 5, '#112233']);
  const doc = CORE.createDoc({ plain: false, marks: many });
  assert.equal(doc.count(), 5000);
  assert.equal(doc.canUndo(), false);
});

// ----------------------------------------------------------- panel integration

function makeDom() {
  class ClassList {
    constructor(node) { this.node = node; this.values = new Set(); }
    add(c) { this.values.add(c); this.sync(); }
    remove(c) { this.values.delete(c); this.sync(); }
    toggle(c, on) { if (on === undefined) on = !this.values.has(c); if (on) this.values.add(c); else this.values.delete(c); this.sync(); return on; }
    contains(c) { return this.values.has(c); }
    sync() { this.node.className = [...this.values].join(' '); }
  }
  class Node {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.style = {};
      this.dataset = {};
      this.attrs = {};
      this.listeners = new Map();
      this.className = '';
      this.classList = new ClassList(this);
      this.textContent = '';
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.id = '';
      this.type = '';
      this.value = '';
      this.width = 200;
      this.height = 200;
      this.clientWidth = 400;
      this.clientHeight = 300;
      this._ctx = {
        setTransform() {}, clearRect() {}, save() {}, restore() {}, beginPath() {},
        arc() {}, stroke() {}, strokeStyle: '', lineWidth: 1
      };
    }
    setAttribute(k, v) {
      this.attrs[k] = String(v);
      if (k === 'id') this.id = String(v);
      else if (k === 'class') this.className = String(v);
      else if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        this.dataset[camel] = String(v);
      }
    }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
    removeChild(child) {
      const i = this.children.indexOf(child);
      if (i >= 0) this.children.splice(i, 1);
      child.parentNode = null;
      return child;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    }
    fire(type, ev) {
      const event = Object.assign({ stopPropagation() {}, preventDefault() {}, target: this }, ev || {});
      for (const fn of (this.listeners.get(type) || []).slice()) fn(event);
    }
    contains(node) {
      for (let n = node; n; n = n.parentNode) if (n === this) return true;
      return false;
    }
    closest() { return null; }
    getBoundingClientRect() { return { left: 0, top: 0, width: this.width, height: this.height, right: this.width, bottom: this.height }; }
    getContext() { return this._ctx; }
    setPointerCapture() {}
    releasePointerCapture() {}
  }
  const document = {
    body: new Node('body'),
    listeners: new Map(),
    createElement(tag) { return new Node(tag); },
    createDocumentFragment() { return new Node('fragment'); },
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    }
  };
  let raf = 0;
  const window = {
    devicePixelRatio: 1,
    addEventListener() {},
    removeEventListener() {}
  };
  return {
    document, window,
    requestAnimationFrame() { raf += 1; return raf; },
    cancelAnimationFrame() {}
  };
}

function walk(node, fn) {
  fn(node);
  for (const child of node.children) walk(child, fn);
}
function findById(rootNode, id) {
  let found = null;
  walk(rootNode, (n) => { if (!found && n.id === id) found = n; });
  return found;
}

test('editor UI has no mark counter/capacity hint, handles 5000+ points and keeps draft on strict save false', () => {
  const src = fs.readFileSync(path.join(root, 'src/paint-editor.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'src/paint-editor.css'), 'utf8');
  assert.ok(!/MAX_MARKS|paint-count|笔迹已满/.test(src), 'no hard cap, denominator or capacity hint in editor JS');
  assert.ok(!css.includes('.paint-count'), 'no counter pill CSS');

  const dom = makeDom();
  const slotEntry = { coat: {} };
  const L = {
    install() {},
    of() { return slotEntry; },
    build() { return { base: 'bai' }; },
    coat() { return slotEntry.coat; }
  };
  const R = {
    VIEW: { left: -104, right: 104, up: 104, down: -104 },
    create() {
      return {
        gl: null,
        pick(px) { return { part: 0, x: px - 100, y: 0, z: 0 }; },
        render() {}
      };
    },
    whiskers() {}
  };
  const P = { STAND: {}, SIT: {}, solve() { return {}; } };
  dom.window.CatLooks = L;
  dom.window.CatPose = P;
  dom.window.CatRender = R;
  const ctx = vm.createContext({
    window: dom.window,
    document: dom.document,
    Math,
    console,
    requestAnimationFrame: dom.requestAnimationFrame,
    cancelAnimationFrame: dom.cancelAnimationFrame
  });
  vm.runInContext(src, ctx, { filename: 'src/paint-editor.js' });
  const Editor = dom.window.CatPaintEditor;

  const saved = [];
  let saveResult = false;
  let closed = 0;
  const handle = Editor.open({
    look: 'bai',
    onSave(paint) { saved.push(paint); return saveResult; },
    onClose() { closed += 1; }
  });
  assert.ok(handle);
  assert.equal(findById(dom.document.body, 'paint-count'), null, 'no denominator element');
  const texts = [];
  walk(dom.document.body, (n) => { if (n.textContent) texts.push(n.textContent); });
  assert.ok(!texts.some((t) => /256|已满/.test(t)), 'no capacity copy in the panel');

  const width = findById(dom.document.body, 'paint-width');
  width.value = '1';
  width.fire('input');
  const stage = findById(dom.document.body, 'paint-stage');
  const canvas = findById(dom.document.body, 'paint-canvas');
  stage.fire('pointerdown', { button: 0, pointerId: 7, clientX: 100, clientY: 50, target: canvas });
  for (let i = 0; i < 25; i++) {
    stage.fire('pointermove', { pointerId: 7, clientX: i % 2 ? 200 : 0, clientY: 50, target: canvas });
  }
  stage.fire('pointerup', { pointerId: 7, target: stage });

  const panelRoot = findById(dom.document.body, 'paint-editor');
  const longCount = Number(panelRoot.dataset.marks);
  assert.ok(longCount > 5000, 'one real drag stored ' + longCount + ' points');

  findById(dom.document.body, 'paint-undo').fire('click');
  assert.equal(panelRoot.dataset.marks, '0', 'the whole long stroke undoes as one step');
  findById(dom.document.body, 'paint-redo').fire('click');
  assert.equal(Number(panelRoot.dataset.marks), longCount, 'redo restores all long-stroke points');

  findById(dom.document.body, 'paint-save').fire('click');
  assert.equal(closed, 0, 'strict false does not close');
  assert.equal(findById(dom.document.body, 'paint-editor'), panelRoot, 'panel and draft stay open');
  assert.equal(panelRoot.dataset.marks, String(longCount), 'draft points remain after failed save');
  const err = findById(dom.document.body, 'paint-save-error');
  assert.equal(err.hidden, false);
  assert.match(err.textContent, /存储失败/);
  assert.equal(panelRoot.dataset.saveState, 'error');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].marks.length, longCount, 'onSave received the complete paint');
  assert.equal(slotEntry.coat.paint.marks.length, longCount, 'preview keeps the full draft');

  saveResult = 0; // falsy but not strictly false: save should complete and close
  findById(dom.document.body, 'paint-save').fire('click');
  assert.equal(closed, 1);
  assert.equal(findById(dom.document.body, 'paint-editor'), null);
  assert.equal(saved.length, 2);
  assert.equal(saved[1].marks.length, longCount);

  // Clearing a non-plain draft must save null so storage removes the paint overlay.
  saveResult = true;
  Editor.open({
    look: 'bai',
    onSave(paint) { saved.push(paint); return saveResult; },
    onClose() { closed += 1; }
  });
  const reopenedRoot = findById(dom.document.body, 'paint-editor');
  assert.ok(Number(reopenedRoot.dataset.marks) > 5000, 'existing long paint is seeded on reopen');
  findById(dom.document.body, 'paint-clear').fire('click');
  assert.equal(reopenedRoot.dataset.marks, '0');
  assert.equal(findById(dom.document.body, 'paint-clear').disabled, true);
  assert.equal(findById(dom.document.body, 'paint-undo').disabled, false);
  assert.equal(slotEntry.coat.paint.marks.length, 0, 'live preview shows the cleared draft');
  findById(dom.document.body, 'paint-save').fire('click');
  assert.equal(closed, 2, 'cleared draft saves and closes');
  assert.equal(saved.length, 3);
  assert.equal(saved[2], null, 'onSave receives null for an empty non-plain draft');
});
