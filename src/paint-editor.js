// DuoCats v0.3.3 — hand-painted coat editor.
// Public: window.CatPaintEditor.open({ look, onSave, onClose }) -> { close() }
// Owns its own DOM, its scoped CSS (#paint-editor) and the CatLooks slot 'custom-paint'.
//
// Paint data handed to the caller and to the renderer:
//   { plain: boolean, marks: [[part, x, y, z, radius, '#rrggbb' | 'erase'], ...] }
// part: 0 torso, 1 head, 2 front-left, 3 front-right, 4 back-left, 5 back-right, 6 tail.
// x, y, z are the *local* coordinates of that part (rigid frame, model units, y up, z forward),
// exactly as renderer.pick() returns them. They are stored untouched: turning the cat, zooming or
// switching stand/sit never rewrites a mark, because the part carries its own frame.
(function () {
  'use strict';

  const PARTS = 7;
  const COORD = 256;
  const MIN_RADIUS = 1;
  const MAX_RADIUS = 32;
  const SLOT = 'custom-paint';
  const ERASE = 'erase';
  const COLOR_RE = /^#[0-9a-f]{6}$/;
  const DEG = Math.PI / 180;
  const UNDO_DEPTH = 64;
  const SWATCHES = [
    '#1c211d', '#ffffff', '#cf2b37', '#f0b63a', '#e8792f', '#7a5cc4',
    '#3d7bc4', '#3fa88a', '#e86f9c', '#8a5a3c', '#8b93a1', '#c9d1c4'
  ];

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const round2 = (v) => Math.round(v * 100) / 100;

  // ---------------------------------------------------------------- paint data

  function hexOf(v) {
    if (typeof v !== 'string') return null;
    const s = v.trim().toLowerCase();
    if (s === ERASE) return ERASE;
    return COLOR_RE.test(s) ? s : null;
  }

  // One mark as [part, x, y, z, radius, colour]; anything out of range is trimmed, garbage is rejected.
  function normalizeMark(raw) {
    if (!raw) return null;
    const a = Array.isArray(raw) ? raw : [raw.part, raw.x, raw.y, raw.z, raw.radius, raw.color];
    if (a.length < 6) return null;
    const part = Number(a[0]);
    const x = Number(a[1]);
    const y = Number(a[2]);
    const z = Number(a[3]);
    const radius = Number(a[4]);
    if (![part, x, y, z, radius].every(Number.isFinite)) return null;
    const color = hexOf(a[5]);
    if (!color) return null;
    return [
      clamp(Math.round(part), 0, PARTS - 1),
      clamp(round2(x), -COORD, COORD),
      clamp(round2(y), -COORD, COORD),
      clamp(round2(z), -COORD, COORD),
      clamp(round2(radius), MIN_RADIUS, MAX_RADIUS),
      color
    ];
  }

  // A quick drag must still leave a continuous line: fill the gap with evenly spaced dabs.
  // Returns the dabs after `from` (excluding it). `budget` is optional for callers that need a cap.
  function strokePoints(from, to, radius, budget) {
    const limit = budget === undefined ? Infinity : budget;
    if (!from || !to || !(limit > 0)) return [];
    const d = Math.hypot(to[1] - from[1], to[2] - from[2], to[3] - from[3]);
    // Under half a model unit the dab would sit inside the previous one: a pointer that stays put
    // while the button is down would only repeat the same point, so it draws nothing.
    if (!(d > 0.45)) return [];
    const step = Math.max(0.9, radius * 0.5);
    const n = Math.min(limit, Math.max(1, Math.ceil(d / step)));
    const out = [];
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      out.push([
        to[0],
        from[1] + (to[1] - from[1]) * t,
        from[2] + (to[2] - from[2]) * t,
        from[3] + (to[3] - from[3]) * t
      ]);
    }
    return out;
  }

  // The paint document: pure data, no DOM. One stroke (begin..end) is one undo step.
  function createDoc(initial) {
    let marks = [];
    let plain = !!(initial && initial.plain);
    let version = 0;
    let pendingStart = -1;
    const undoStack = [];
    const redoStack = [];

    function add(raw) {
      const m = normalizeMark(raw);
      if (!m) return false;
      marks.push(m);
      version += 1;
      return true;
    }

    // Seed from an existing paint overlay without recording it as an undoable edit.
    if (initial && Array.isArray(initial.marks)) initial.marks.forEach((m) => add(m));

    function record(entry) {
      undoStack.push(entry);
      if (undoStack.length > UNDO_DEPTH) undoStack.shift();
      redoStack.length = 0;
    }

    function begin() { pendingStart = marks.length; }

    function end() {
      if (pendingStart < 0) return false;
      const start = pendingStart;
      pendingStart = -1;
      if (marks.length <= start) return false;
      // History stores only this stroke's new marks, never a copy of the whole document.
      record({ kind: 'add', added: marks.slice(start) });
      return true;
    }

    function undo() {
      if (!undoStack.length) return false;
      const entry = undoStack.pop();
      if (entry.kind === 'add') {
        marks.length -= entry.added.length;
      } else {
        marks = entry.removed;
        entry.removed = null;
      }
      redoStack.push(entry);
      version += 1;
      return true;
    }

    function redo() {
      if (!redoStack.length) return false;
      const entry = redoStack.pop();
      if (entry.kind === 'add') {
        for (const m of entry.added) marks.push(m);
      } else {
        entry.removed = marks;
        marks = [];
      }
      undoStack.push(entry);
      version += 1;
      return true;
    }

    function clear() {
      if (!marks.length) return false;
      const removed = marks;
      marks = [];
      pendingStart = -1;
      record({ kind: 'clear', removed });
      version += 1;
      return true;
    }

    return {
      add,
      begin,
      end,
      undo,
      redo,
      clear,
      setPlain(v) { plain = !!v; version += 1; },
      marks: () => marks.slice(),
      count: () => marks.length,
      room: () => Infinity,
      plain: () => plain,
      version: () => version,
      canUndo: () => undoStack.length > 0,
      canRedo: () => redoStack.length > 0,
      // An empty, non-plain draft means "no paint overlay": null lets storage remove paint.
      toPaint: () => (plain || marks.length ? { plain: plain, marks: marks.map((m) => m.slice()) } : null)
    };
  }

  // --------------------------------------------------------------------- panel

  let active = null;

  function el(tag, cls, attrs) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (attrs) for (const k of Object.keys(attrs)) {
      const v = attrs[k];
      if (k === 'text') node.textContent = v;
      else if (typeof v === 'function') node.addEventListener(k.replace(/^on/, ''), v);
      else if (k in node) node[k] = v;
      else node.setAttribute(k, v);
    }
    return node;
  }

  function open(options) {
    if (active) return active;
    const opts = options || {};
    const L = window.CatLooks, P = window.CatPose, R = window.CatRender;
    if (!L || !P || !R) throw new Error('CatPaintEditor needs CatLooks, CatPose and CatRender');

    const VIEW = R.VIEW;
    const state = {
      look: opts.look === undefined ? 'bai' : opts.look,
      yaw: 0,
      elev: 0,
      pose: 'stand',
      zoom: 1,
      tool: 'brush',
      color: SWATCHES[2],
      width: 8,
      shape: null,
      ppu: 1,
      hover: null,
      last: null,
      drawing: null,
      rotating: null,
      closed: false,
      dirty: true
    };

    L.install(SLOT, state.look);
    const slotEntry = L.of(SLOT);
    const build = L.build(SLOT);
    // Re-opening a cat that is already painted must start from those marks, or the first save
    // would wipe what the user drew earlier. Seeding is not an undoable edit.
    const seeded = (slotEntry && slotEntry.coat && slotEntry.coat.paint) || null;
    const doc = createDoc(seeded || {});

    // ---- DOM
    const root = el('div', 'paint-editor', { id: 'paint-editor', 'data-open': '1' });
    const panel = el('div', 'paint-panel', { id: 'paint-panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': '手绘外观' });

    const head = el('div', 'paint-head');
    const heading = el('div', 'paint-heading');
    heading.appendChild(el('b', null, { text: '绘制宠物花色' }));
    heading.appendChild(el('span', null, { text: '左键绘制，右键拖动旋转' }));
    const closeEl = el('button', 'paint-icon', { id: 'paint-close', type: 'button', 'aria-label': '关闭', text: '✕' });
    head.appendChild(heading);
    head.appendChild(closeEl);

    const body = el('div', 'paint-body');
    const stage = el('div', 'paint-stage', { id: 'paint-stage' });
    const canvas = el('canvas', 'paint-canvas', { id: 'paint-canvas' });
    const whisk = el('canvas', 'paint-whisk', { id: 'paint-whisk' });
    const hintEl = el('div', 'paint-hint', { id: 'paint-hint' });
    hintEl.hidden = true;
    const stageBar = el('div', 'paint-stage-bar');
    stage.appendChild(canvas);
    stage.appendChild(whisk);
    stage.appendChild(hintEl);
    stage.appendChild(stageBar);

    const side = el('aside', 'paint-side');

    function section(title, node) {
      const sec = el('section', 'paint-sec');
      if (title) sec.appendChild(el('h4', null, { text: title }));
      if (node) sec.appendChild(node);
      return sec;
    }
    function sectionOf(headNode, node) {
      const sec = el('section', 'paint-sec');
      if (headNode) sec.appendChild(headNode);
      if (node) sec.appendChild(node);
      return sec;
    }
    function row(children) {
      const r = el('div', 'paint-row');
      for (const c of children) r.appendChild(c);
      return r;
    }

    // tools
    const toolBrush = el('button', 'paint-tool', { id: 'paint-tool-brush', type: 'button', 'aria-pressed': 'true', text: '画笔' });
    const toolStamp = el('button', 'paint-tool', { id: 'paint-tool-stamp', type: 'button', 'aria-pressed': 'false', text: '印章' });
    const toolErase = el('button', 'paint-tool', { id: 'paint-tool-erase', type: 'button', 'aria-pressed': 'false', text: '橡皮' });

    // colours
    const swatchBox = el('div', 'paint-swatches', { id: 'paint-swatches' });
    const swatchNodes = SWATCHES.map((c) => {
      const b = el('button', 'paint-swatch', { type: 'button', 'data-color': c, 'aria-pressed': 'false', 'aria-label': c });
      b.style.background = c;
      swatchBox.appendChild(b);
      return b;
    });
    const colorInput = el('input', 'paint-color', { id: 'paint-color', type: 'color', value: SWATCHES[2], 'aria-label': '自定义颜色' });
    const colorRow = el('label', 'paint-inline');
    colorRow.appendChild(el('span', null, { text: '自定义' }));
    colorRow.appendChild(colorInput);

    // width
    const widthLabel = el('span', 'paint-num', { id: 'paint-width-label', text: '8' });
    const widthHead = el('h4', null, { text: '笔宽 ' });
    widthHead.appendChild(widthLabel);
    const widthInput = el('input', 'paint-range', { id: 'paint-width', type: 'range', min: '1', max: '32', step: '1', value: '8', 'aria-label': '笔宽' });

    // plain
    const plainInput = el('input', null, { id: 'paint-plain', type: 'checkbox' });
    const plainRow = el('label', 'paint-switch');
    plainRow.appendChild(plainInput);
    const plainText = el('span', 'paint-switch-text');
    plainText.appendChild(el('b', null, { text: '纯底色' }));
    plainText.appendChild(el('i', null, { text: '隐藏花纹与渐变，只留底色' }));
    plainRow.appendChild(plainText);

    // history
    const undoEl = el('button', 'paint-btn paint-btn-ghost', { id: 'paint-undo', type: 'button', text: '撤销', disabled: true });
    const redoEl = el('button', 'paint-btn paint-btn-ghost', { id: 'paint-redo', type: 'button', text: '重做', disabled: true });
    const clearEl = el('button', 'paint-btn paint-btn-ghost', { id: 'paint-clear', type: 'button', text: '清除笔迹', disabled: true });

    // pose / view / zoom on the stage itself
    const poseStand = el('button', 'paint-chip', { id: 'paint-pose-stand', type: 'button', 'aria-pressed': 'true', text: '站' });
    const poseSit = el('button', 'paint-chip', { id: 'paint-pose-sit', type: 'button', 'aria-pressed': 'false', text: '坐' });
    const viewFront = el('button', 'paint-chip', { id: 'paint-view-front', type: 'button', text: '正面' });
    const viewSide = el('button', 'paint-chip', { id: 'paint-view-side', type: 'button', text: '侧面' });
    const viewBack = el('button', 'paint-chip', { id: 'paint-view-back', type: 'button', text: '背面' });
    const viewTop = el('button', 'paint-chip', { id: 'paint-view-top', type: 'button', text: '俯视' });
    const zoomOut = el('button', 'paint-chip', { id: 'paint-zoom-out', type: 'button', text: '−', 'aria-label': '缩小' });
    const zoomIn = el('button', 'paint-chip', { id: 'paint-zoom-in', type: 'button', text: '＋', 'aria-label': '放大' });

    stageBar.appendChild(poseStand);
    stageBar.appendChild(poseSit);
    stageBar.appendChild(el('span', 'paint-sep'));
    stageBar.appendChild(viewFront);
    stageBar.appendChild(viewSide);
    stageBar.appendChild(viewBack);
    stageBar.appendChild(viewTop);
    stageBar.appendChild(el('span', 'paint-sep'));
    stageBar.appendChild(zoomOut);
    stageBar.appendChild(zoomIn);

    // yaw / zoom sliders
    const yawLabel = el('span', 'paint-num', { id: 'paint-yaw-label', text: '0°' });
    const yawHead = el('h4', null, { text: '转动 ' });
    yawHead.appendChild(yawLabel);
    const yawInput = el('input', 'paint-range', { id: 'paint-yaw', type: 'range', min: '-180', max: '180', step: '1', value: '0', 'aria-label': '水平旋转' });
    const zoomLabel = el('span', 'paint-num', { id: 'paint-zoom-label', text: '100%' });
    const zoomHead = el('h4', null, { text: '缩放 ' });
    zoomHead.appendChild(zoomLabel);
    const zoomInput = el('input', 'paint-range', { id: 'paint-zoom', type: 'range', min: '40', max: '260', step: '1', value: '100', 'aria-label': '缩放' });

    const colorBox = document.createDocumentFragment();
    colorBox.appendChild(swatchBox);
    colorBox.appendChild(colorRow);

    side.appendChild(section('工具', row([toolBrush, toolStamp, toolErase])));
    side.appendChild(section('颜色', colorBox));
    side.appendChild(sectionOf(widthHead, widthInput));
    side.appendChild(section(null, plainRow));
    side.appendChild(section(null, row([undoEl, redoEl, clearEl])));
    side.appendChild(sectionOf(yawHead, yawInput));
    side.appendChild(sectionOf(zoomHead, zoomInput));

    body.appendChild(stage);
    body.appendChild(side);

    const foot = el('div', 'paint-foot');
    const footInfo = el('div', 'paint-foot-info');
    footInfo.appendChild(el('div', 'paint-note', { text: '左键涂画 · 右键拖动转视角 · 滚轮缩放 · Ctrl+Z 撤销 · Esc 取消' }));
    const saveErrorEl = el('div', 'paint-save-error', { id: 'paint-save-error', role: 'alert', hidden: true, text: '存储失败，草稿仍保留，请重试保存' });
    footInfo.appendChild(saveErrorEl);
    foot.appendChild(footInfo);
    const actions = el('div', 'paint-actions');
    const cancelEl = el('button', 'paint-btn', { id: 'paint-cancel', type: 'button', text: '取消' });
    const saveEl = el('button', 'paint-btn paint-btn-primary', { id: 'paint-save', type: 'button', text: '保存' });
    actions.appendChild(cancelEl);
    actions.appendChild(saveEl);
    foot.appendChild(actions);

    panel.appendChild(head);
    panel.appendChild(body);
    panel.appendChild(foot);
    root.appendChild(panel);
    document.body.appendChild(root);

    // ---- rendering
    let renderer = null;
    try {
      renderer = R.create(canvas, SLOT);
    } catch (e) {
      renderer = null;
    }
    const canPaint = !!(renderer && typeof renderer.pick === 'function');
    let raf = 0;
    let lastSize = '';
    let previewPaint = null;
    let previewVersion = -1;
    let renderState = renderer?.state;
    const stopWatching = R._debug?.onChange?.(() => {
      if (state.closed || renderState === renderer?.state) return;
      renderState = renderer?.state;
      invalidate();
    });

    function buildFor() { return state.elev ? Object.assign({}, build, { view: state.elev }) : build; }

    function invalidate() {
      state.dirty = true;
      if (!raf) raf = requestAnimationFrame(tick);
    }

    function tick() {
      raf = 0;
      if (state.closed || !state.dirty) return;
      state.dirty = false;
      draw();
    }

    function hintText() {
      if (!renderer) return '这台机器没有可用的 WebGL2，只能预览界面，无法作画。';
      if (renderer.plain) return '简化预览中，暂时无法落笔。已有笔迹保留，恢复后会自动显示。';
      if (!canPaint) return '渲染器的拾取接口还未就绪，暂时无法落笔。';
      return '';
    }

    function sync() {
      const v = doc.version();
      if (!previewPaint || previewVersion !== v) {
        previewVersion = v;
        // The renderer only reads these immutable marks. Save still gets an isolated deep copy.
        previewPaint = { plain: doc.plain(), marks: doc.marks() };
      }
      slotEntry.coat.paint = previewPaint;
      root.dataset.marks = String(doc.count());
      root.dataset.plain = doc.plain() ? '1' : '0';
      undoEl.disabled = !doc.canUndo();
      redoEl.disabled = !doc.canRedo();
      clearEl.disabled = doc.count() === 0;
      const hint = hintText();
      hintEl.textContent = hint;
      hintEl.hidden = !hint;
      invalidate();
    }

    function setTool(tool) {
      state.tool = tool;
      toolBrush.setAttribute('aria-pressed', tool === 'brush' ? 'true' : 'false');
      toolStamp.setAttribute('aria-pressed', tool === 'stamp' ? 'true' : 'false');
      toolErase.setAttribute('aria-pressed', tool === 'erase' ? 'true' : 'false');
      root.dataset.tool = tool;
      stage.classList.toggle('is-erase', tool === 'erase');
      invalidate();
    }

    function setColor(color) {
      const c = hexOf(color);
      if (c === ERASE) return;
      state.color = c || state.color;
      colorInput.value = state.color;
      for (const b of swatchNodes) b.setAttribute('aria-pressed', b.dataset.color === state.color ? 'true' : 'false');
      if (state.tool === 'erase') setTool('brush');
      invalidate();
    }

    function setWidth(w) {
      state.width = clamp(Math.round(w), MIN_RADIUS, MAX_RADIUS);
      widthInput.value = String(state.width);
      widthLabel.textContent = String(state.width);
      invalidate();
    }

    function setYaw(v, clearElev) {
      state.yaw = clamp(Math.round(v), -180, 180);
      if (clearElev) state.elev = 0;
      yawInput.value = String(state.yaw);
      yawLabel.textContent = state.yaw + '°';
      invalidate();
    }

    function setZoom(v) {
      state.zoom = clamp(v, 0.4, 2.6);
      const pct = Math.round(state.zoom * 100);
      zoomInput.value = String(pct);
      zoomLabel.textContent = pct + '%';
      invalidate();
    }

    function setPose(pose) {
      state.pose = pose;
      poseStand.setAttribute('aria-pressed', pose === 'stand' ? 'true' : 'false');
      poseSit.setAttribute('aria-pressed', pose === 'sit' ? 'true' : 'false');
      invalidate();
    }

    function setView(name) {
      if (name === 'front') setYaw(0, true);
      else if (name === 'side') setYaw(90, true);
      else if (name === 'back') setYaw(180, true);
      else if (name === 'top') { state.elev = 62; setYaw(0, false); }
    }

    function draw() {
      if (state.closed) return;
      const w = stage.clientWidth, h = stage.clientHeight;
      if (!w || !h) return;
      const dpr = Math.min(2.5, window.devicePixelRatio || 1);
      // Fit the cat itself (~148 model units tall inside the 208x200 VIEW box) rather
      // than the whole VIEW box; .paint-stage trims the transparent margin and CSS
      // shifts the canvas so model y=0 sits at the centre of the stage's content box.
      const fit = Math.min(w / 195, h / 195);
      const scale = Math.max(0.2, fit * state.zoom * 0.94);
      const ppu = scale * dpr;
      state.ppu = ppu;
      const cw = Math.ceil((VIEW.left + VIEW.right) * scale);
      const ch = Math.ceil((VIEW.up + VIEW.down) * scale);
      const key = cw + 'x' + ch + '@' + dpr.toFixed(2);
      if (key !== lastSize) {
        lastSize = key;
        canvas.style.width = cw + 'px';
        canvas.style.height = ch + 'px';
        whisk.style.width = cw + 'px';
        whisk.style.height = ch + 'px';
      }
      if (!renderer) return;

      const pose = Object.assign({}, state.pose === 'sit' ? P.SIT : P.STAND);
      const shape = P.solve(pose, state.yaw * DEG, buildFor());
      state.shape = shape;
      renderer.render(shape, ppu, 0, 0, 2, 0.9);
      const hint = hintText();
      if (hintEl.textContent !== hint) hintEl.textContent = hint;
      hintEl.hidden = !hint;

      if (whisk.width !== canvas.width || whisk.height !== canvas.height) {
        whisk.width = canvas.width;
        whisk.height = canvas.height;
      }
      const g = whisk.getContext('2d');
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, whisk.width, whisk.height);

      const coat = L.coat(SLOT);
      if (coat && coat.whiskers) {
        g.save();
        g.setTransform(ppu, 0, 0, ppu, VIEW.left * ppu, VIEW.up * ppu);
        R.whiskers(g, shape, coat, ppu);
        g.restore();
      }
      if (state.hover && canPaint) drawRing(g, state.hover);
    }

    function drawRing(g, hit) {
      const r = Math.max(4, state.width * state.ppu);
      g.save();
      g.beginPath();
      g.arc(hit.px, hit.py, r, 0, Math.PI * 2);
      g.strokeStyle = state.tool === 'erase' ? 'rgba(255,255,255,.95)' : 'rgba(255,255,255,.85)';
      g.lineWidth = 2;
      g.stroke();
      g.strokeStyle = 'rgba(28,33,29,.45)';
      g.lineWidth = 1;
      g.stroke();
      g.restore();
    }

    // ---- hit testing: device pixels, canvas top-left origin, straight into renderer.pick
    function hitAtPixels(px, py) {
      if (!canPaint || renderer.plain) return null;
      let h = null;
      try { h = renderer.pick(px, py); } catch (e) { h = null; }
      if (!h) return null;
      const m = normalizeMark([h.part, h.x, h.y, h.z, state.width, state.tool === 'erase' ? ERASE : state.color]);
      if (!m) return null;
      return { part: m[0], x: m[1], y: m[2], z: m[3], px: px, py: py };
    }

    function hitAt(ev) {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      const px = (ev.clientX - rect.left) * (canvas.width / rect.width);
      const py = (ev.clientY - rect.top) * (canvas.height / rect.height);
      return hitAtPixels(px, py);
    }

    // ---- painting
    function dab(hit) {
      const color = state.tool === 'erase' ? ERASE : state.color;
      const radius = state.width;
      const at = [hit.part, hit.x, hit.y, hit.z];
      if (state.tool === 'stamp' || !state.last) {
        doc.add([at[0], at[1], at[2], at[3], radius, color]);
      } else {
        for (const p of strokePoints(state.last, at, radius, doc.room())) {
          if (!doc.add([p[0], p[1], p[2], p[3], radius, color])) break;
        }
      }
      state.last = state.tool === 'stamp' ? null : at;
    }

    function startPaint(ev) {
      const hit = hitAt(ev);
      if (!hit) return;
      doc.begin();
      state.drawing = ev.pointerId;
      state.last = null;
      dab(hit);
      sync();
    }

    function movePaint(ev) {
      const hit = hitAt(ev);
      if (!hit) { state.last = null; return; }
      dab(hit);
      sync();
    }

    function endPaint() {
      if (state.drawing === null) return;
      state.drawing = null;
      state.last = null;
      doc.end();
      sync();
    }

    function startRotate(ev) {
      state.rotating = { id: ev.pointerId, x: ev.clientX, yaw: state.yaw };
      try { stage.setPointerCapture(ev.pointerId); } catch (e) { /* rotation still works inside the stage */ }
    }

    function moveRotate(ev) {
      const r = state.rotating;
      if (!r || r.id !== ev.pointerId) return;
      setYaw(r.yaw + (ev.clientX - r.x) * 0.6, false);
    }

    // ---- events
    stage.addEventListener('pointerdown', (ev) => {
      // The chips live inside the stage. Capturing the pointer here would retarget their
      // pointerup to the stage, so the browser never fires a click on the chip itself.
      if (ev.target !== canvas && ev.target.closest && ev.target.closest('.paint-stage-bar')) return;
      if (ev.button === 2) { startRotate(ev); return; }
      if (ev.button !== 0 || state.drawing !== null) return;
      try { stage.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
      startPaint(ev);
    });

    stage.addEventListener('pointermove', (ev) => {
      if (state.rotating) { moveRotate(ev); return; }
      if (state.drawing !== null) {
        if (state.drawing === ev.pointerId) movePaint(ev);
        return;
      }
      const hit = hitAt(ev);
      const before = state.hover ? state.hover.px + ':' + state.hover.py : '';
      state.hover = hit ? { px: hit.px, py: hit.py } : null;
      const after = state.hover ? state.hover.px + ':' + state.hover.py : '';
      if (before !== after) invalidate();
    });

    function release(ev) {
      if (state.rotating && state.rotating.id === ev.pointerId) state.rotating = null;
      if (state.drawing !== null && state.drawing === ev.pointerId) endPaint();
      try { stage.releasePointerCapture(ev.pointerId); } catch (e) { /* not captured */ }
    }
    stage.addEventListener('pointerup', release);
    stage.addEventListener('pointercancel', release);
    stage.addEventListener('pointerleave', () => {
      if (state.drawing === null && !state.rotating && state.hover) { state.hover = null; invalidate(); }
    });

    stage.addEventListener('wheel', (ev) => {
      ev.preventDefault();
      setZoom(state.zoom * Math.exp(-ev.deltaY * 0.0016));
    }, { passive: false });

    toolBrush.addEventListener('click', () => setTool('brush'));
    toolStamp.addEventListener('click', () => setTool('stamp'));
    toolErase.addEventListener('click', () => setTool('erase'));

    for (const b of swatchNodes) b.addEventListener('click', () => setColor(b.dataset.color));
    colorInput.addEventListener('input', () => setColor(colorInput.value));
    widthInput.addEventListener('input', () => setWidth(Number(widthInput.value)));

    plainInput.addEventListener('change', () => { doc.setPlain(plainInput.checked); sync(); });

    undoEl.addEventListener('click', () => { if (doc.undo()) sync(); });
    redoEl.addEventListener('click', () => { if (doc.redo()) sync(); });
    clearEl.addEventListener('click', () => { if (doc.clear()) sync(); });

    poseStand.addEventListener('click', () => setPose('stand'));
    poseSit.addEventListener('click', () => setPose('sit'));
    viewFront.addEventListener('click', () => setView('front'));
    viewSide.addEventListener('click', () => setView('side'));
    viewBack.addEventListener('click', () => setView('back'));
    viewTop.addEventListener('click', () => setView('top'));
    zoomOut.addEventListener('click', () => setZoom(state.zoom - 0.12));
    zoomIn.addEventListener('click', () => setZoom(state.zoom + 0.12));
    yawInput.addEventListener('input', () => setYaw(Number(yawInput.value), false));
    zoomInput.addEventListener('input', () => setZoom(Number(zoomInput.value) / 100));

    // Contract: onSave(paint) runs first and finishes synchronously, then onClose fires.
    saveEl.addEventListener('click', () => {
      if (state.closed) return;
      saveErrorEl.hidden = true;
      const paint = doc.toPaint();
      if (typeof opts.onSave === 'function' && opts.onSave(paint) === false) {
        saveErrorEl.hidden = false;
        root.dataset.saveState = 'error';
        return;
      }
      delete root.dataset.saveState;
      close();
    });
    cancelEl.addEventListener('click', () => close());
    closeEl.addEventListener('click', () => close());

    // Keep the page (and the cat behind) from hearing anything that happens inside the panel.
    const stop = (ev) => { ev.stopPropagation(); };
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick', 'auxclick', 'keydown', 'keyup']) {
      root.addEventListener(type, stop);
    }
    root.addEventListener('contextmenu', (ev) => { ev.stopPropagation(); ev.preventDefault(); });
    root.addEventListener('wheel', (ev) => { ev.stopPropagation(); ev.preventDefault(); }, { passive: false });

    function onKey(ev) {
      if (state.closed) return;
      const k = ev.key;
      if (k === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        close();
        return;
      }
      // The canvas cannot take focus, so a click leaves focus on <body>: the shortcuts have to stay
      // global while the panel is open. Only plain typing inside a field of the panel is skipped.
      const mod = ev.ctrlKey || ev.metaKey;
      const field = ev.target && typeof ev.target.closest === 'function'
        ? ev.target.closest('input, textarea, select, [contenteditable]')
        : null;
      if (field && root.contains(field) && !mod) return;
      if (mod && (k === 'z' || k === 'Z')) {
        ev.preventDefault();
        ev.stopPropagation();
        if (ev.shiftKey ? doc.redo() : doc.undo()) sync();
        return;
      }
      if (mod && (k === 'y' || k === 'Y')) {
        ev.preventDefault();
        ev.stopPropagation();
        if (doc.redo()) sync();
        return;
      }
      if (k === '[') setWidth(state.width - 1);
      else if (k === ']') setWidth(state.width + 1);
      else if (k === 'b' || k === 'B') setTool('brush');
      else if (k === 'e' || k === 'E') setTool('erase');
    }
    document.addEventListener('keydown', onKey, true);

    let observer = null;
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(() => invalidate());
      observer.observe(stage);
    } else {
      window.addEventListener('resize', invalidate);
    }

    function close() {
      if (state.closed) return;
      state.closed = true;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      if (observer) observer.disconnect(); else window.removeEventListener('resize', invalidate);
      document.removeEventListener('keydown', onKey, true);
      // The desktop pets and previews share this context. Release only the editor view.
      stopWatching?.();
      renderer?.dispose?.();
      renderer = null;
      if (root.parentNode) root.parentNode.removeChild(root);
      active = null;
      if (typeof opts.onClose === 'function') opts.onClose();
    }

    setTool('brush');
    setColor(SWATCHES[2]);
    setWidth(8);
    setPose('stand');
    setZoom(1);
    sync();

    active = { close: close };
    return active;
  }

  window.CatPaintEditor = {
    open,
    // The paint document is pure data: exposed for the unit tests, which run without a DOM.
    _core: {
      createDoc,
      normalizeMark,
      strokePoints,
      LIMITS: { PARTS, COORD, MIN_RADIUS, MAX_RADIUS, SLOT, ERASE },
      SWATCHES
    }
  };
})();
