// Custom pointer marker and desktop hide-lease controller. Local only: settings
// stay in localStorage via main.js and positions never leave the machine.
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CursorKit = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const CURSOR_STYLES = Object.freeze(['system', 'dot', 'paw']);
  const CURSOR_STROKES = Object.freeze(['auto', 'black', 'white']);
  const SIZE_MIN = 0.75;
  const SIZE_MAX = 1.5;
  const SIZE_DEFAULT = 1;
  const COLOR_DEFAULT = '#cf2b37';
  const COLOR_PRESETS = Object.freeze(['#cf2b37', '#2f7cf6', '#1f9d55', '#e68a00', '#8b5cf6', '#1c211d']);
  const LEASE_INTERVAL = 250;
  const BACKOFF_START = 2000;
  const BACKOFF_MAX = 10000;
  const NOTICE_MS = 5200;
  const MARK_BOX = 34;

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  // Strict #rrggbb hex colour only (no rgb(), named colours, 3/8-digit hex or CSS tricks).
  function isCursorColor(value) {
    return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
  }

  function normalizeColor(value) {
    return isCursorColor(value) ? value.toLowerCase() : COLOR_DEFAULT;
  }

  function normalizeSettings(set) {
    if (!set || typeof set !== 'object') return set;
    if (!CURSOR_STYLES.includes(set.cursor)) set.cursor = 'system';
    if (!CURSOR_STROKES.includes(set.cursorStroke)) set.cursorStroke = 'auto';
    set.cursorColor = normalizeColor(set.cursorColor);
    const size = Number(set.cursorSize);
    set.cursorSize = Number.isFinite(size) ? clamp(size, SIZE_MIN, SIZE_MAX) : SIZE_DEFAULT;
    return set;
  }

  function inViewport(x, y, w, h) {
    return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(w) && Number.isFinite(h)
      && x >= 0 && y >= 0 && x < w && y < h;
  }

  // Native `c` strings carry physical pixels relative to the window origin.
  function physicalToCss(cx, cy, dpr) {
    const scale = Number(dpr);
    const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
    const x = Number(cx) / s;
    const y = Number(cy) / s;
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  }

  function clampSize(value) {
    const n = Number(value);
    return Number.isFinite(n) ? clamp(n, SIZE_MIN, SIZE_MAX) : SIZE_DEFAULT;
  }

  // Shared geometry for the live marker and the settings preview. Hotspot is
  // the centre (16, 16) of the 32x32 viewBox.
  const PAW_SHAPES = '<ellipse cx="7.7" cy="13.6" rx="2.3" ry="3.2" transform="rotate(-24 7.7 13.6)"/>'
    + '<ellipse cx="12.5" cy="8.7" rx="2.4" ry="3.3" transform="rotate(-8 12.5 8.7)"/>'
    + '<ellipse cx="19.5" cy="8.7" rx="2.4" ry="3.3" transform="rotate(8 19.5 8.7)"/>'
    + '<ellipse cx="24.3" cy="13.6" rx="2.3" ry="3.2" transform="rotate(24 24.3 13.6)"/>'
    + '<path d="M16 14.6C20.2 14.6 23.2 17.2 23.2 20.3C23.2 23.2 20.9 24.6 18.6 24.1C17.2 23.8 14.8 23.8 13.4 24.1C11.1 24.6 8.8 23.2 8.8 20.3C8.8 17.2 11.8 14.6 16 14.6Z"/>';
  const DOT_SHAPE = '<circle cx="16" cy="16" r="6.4"/>';

  function glyphMarkup(style, stroke, color) {
    const shapes = style === 'dot' ? DOT_SHAPE : PAW_SHAPES;
    const fill = normalizeColor(color);
    if (stroke === 'black') {
      return `<g fill="${fill}" stroke="#1c211d" stroke-width="2.1" stroke-linejoin="round">${shapes}</g>`;
    }
    if (stroke === 'white') {
      return `<g fill="${fill}" stroke="#ffffff" stroke-width="2.6" stroke-linejoin="round">${shapes}</g>`;
    }
    // auto contrast: white outer halo under a dark inner ring works on light and dark backgrounds.
    return `<g fill="#ffffff" stroke="#ffffff" stroke-width="6" stroke-linejoin="round">${shapes}</g>`
      + `<g fill="${fill}" stroke="#1c211d" stroke-width="1.9" stroke-linejoin="round">${shapes}</g>`;
  }

  function svgMarkup(style, stroke, scale, color) {
    if (style !== 'dot' && style !== 'paw') {
      // Small native-style arrow for the preview swatch in system mode.
      return `<svg viewBox="0 0 32 32" aria-hidden="true" style="width:34px;height:34px;transform:scale(${clampSize(scale)})">`
        + '<path d="M9 4.5 23.5 18h-6.8l3.6 7.4-3.8 1.8-3.5-7.5-4.8 4.8z" fill="#1c211d" stroke="#ffffff" stroke-width="2" stroke-linejoin="round"/>'
        + '</svg>';
    }
    return `<svg viewBox="0 0 32 32" aria-hidden="true" style="width:34px;height:34px;transform:scale(${clampSize(scale)})">${glyphMarkup(style, stroke, color)}</svg>`;
  }

  const setClass = (el, cls, on) => {
    if (!el || !el.classList || !el.classList.toggle) return;
    if (el.classList.contains && el.classList.contains(cls) === !!on) return;
    el.classList.toggle(cls, !!on);
  };

  /**
   * createController(options)
   * State machine + thin DOM adapter. Lease renewal and backoff run off rAF and
   * `now()` (injectable) with no setTimeout so virtual clocks drive all timings.
   */
  function createController(opt = {}) {
    const settings = opt.settings || { cursor: 'system', cursorSize: SIZE_DEFAULT, cursorStroke: 'auto' };
    const desk = !!opt.desk;
    // Desktop native cursor hiding uses Apple Quartz and only works on macOS in the foreground.
    // Keep 'mac' as the default for desktop unit-test harnesses; main.js passes 'win' explicitly.
    const os = opt.os || (desk ? 'mac' : 'web');
    const win = opt.win || (typeof window !== 'undefined' ? window : null);
    const doc = opt.doc || (win && win.document) || (typeof document !== 'undefined' ? document : null);
    const raf = opt.raf || (win && win.requestAnimationFrame ? win.requestAnimationFrame.bind(win) : (cb) => setTimeout(() => cb(now()), 16));
    const caf = opt.caf || (win && win.cancelAnimationFrame ? win.cancelAnimationFrame.bind(win) : clearTimeout);
    const now = opt.now || (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
    const invoke = opt.invoke || (desk && win && win.__TAURI__ && win.__TAURI__.core ? (name, args) => win.__TAURI__.core.invoke(name, args) : null);
    const isBlocked = typeof opt.isBlocked === 'function' ? opt.isBlocked : () => false;
    const getWidth = () => (opt.innerWidth ? opt.innerWidth() : win ? win.innerWidth : 0);
    const getHeight = () => (opt.innerHeight ? opt.innerHeight() : win ? win.innerHeight : 0);

    const rootEl = opt.root || (doc && doc.getElementById ? doc.getElementById('cursor-mark') : null);
    const noteEl = opt.note || (doc && doc.getElementById ? doc.getElementById('cursor-note') : null);
    const hintEl = opt.hint || (doc && doc.getElementById ? doc.getElementById('cursorhint') : null);
    const bodyEl = opt.body || (doc ? doc.body : null);
    const previewEl = opt.preview || (doc && doc.getElementById ? doc.getElementById('cursor-preview-mark') : null);
    const stageEl = opt.stage || (doc && doc.getElementById ? doc.getElementById('cursor-stage') : null);

    // Position in viewport CSS pixels (position:fixed). Null until first real sample.
    let point = null;
    let loopHandle = null;
    let attached = false;
    let destroyed = false;
    let closed = false; // pagehide: stop work until pageshow or explicit sync after dispose
    let frameCount = 0; // incremented once per rAF tick
    let revealedFrame = -1; // frame in which marker was first un-hidden; -1 when hidden
    let markerHealthy = true;
    let markShown = false;
    // App foreground state reported by native `cursor:front` / `cursor:back` messages
    // (NOT DOM focus: this overlay is an unfocused click-through window).
    let front = opt.foreground !== undefined ? !!opt.foreground : true;

    // Lease bookkeeping. All native calls run on one FIFO chain so active:false
    // enqueued after active:true can never execute before it on the native side.
    let ipcTail = Promise.resolve();
    let opSeq = 0;
    let lastTrueSeq = 0;
    let lastFalseSeq = 0;
    let pendingTrue = 0;
    let pendingFalse = 0;
    let leaseEpoch = 0;
    let leaseHeld = false;
    let lastLeaseSentAt = -Infinity;
    let lastLeaseOkAt = -Infinity;
    let wantLease = false;

    // Fallback / retry state.
    let fallback = false;
    let backoff = BACKOFF_START;
    let nextAttemptAt = 0;
    let noticeUntil = 0;
    let noticeText = '';
    let lastPhase = '';
    let lastReason = '';
    let markKey = '';
    let markTransform = '';
    let previewKey = '';

    function hintText(phase, reason) {
      if (phase === 'system') return '使用系统默认指针。设置只保存在这台电脑上。';
      if (phase === 'web') return '网页里显示标记；打开面板或移出窗口时恢复普通指针。';
      if (reason === 'windows') return '当前系统保留普通箭头并叠加小标记（不隐藏原指针）；Mac 版需在应用前台时才隐藏原指针。';
      if (reason === 'background') return 'Mac 需要在本应用前台时才隐藏原指针；切到后台先用普通箭头加小标记，回到前台会自动恢复。';
      if (phase === 'held') return '自定义指针已开启，只在这台电脑上生效。';
      if (phase === 'pending') return '正在开启自定义指针…';
      if (phase === 'fallback') return '这台电脑暂时隐藏不了原指针，先保留箭头和小标记，稍后自动再试。';
      if (reason === 'panel') return '打开设置或面板时先用普通指针，关上后自动换回。';
      if (reason === 'offscreen') return '指针不在窗口里时用普通指针，移回来再显示标记。';
      if (reason === 'hidden') return '窗口隐藏时恢复普通指针。';
      return '移动鼠标后显示标记。';
    }

    // Guard before hiding the system cursor: the custom marker must really exist
    // in the layout with non-zero size and visible styles (checked again a frame later).
    function isMarkerHealthy() {
      if (!rootEl || rootEl.hidden) return false;
      if (typeof rootEl.innerHTML === 'string' && !rootEl.innerHTML.includes('<svg')) return false;
      if (typeof rootEl.querySelector === 'function' && !rootEl.querySelector('svg')) return false;
      if (typeof rootEl.getBoundingClientRect === 'function') {
        const r = rootEl.getBoundingClientRect();
        if (!r || !(r.width > 0) || !(r.height > 0)) return false;
      } else {
        const w = parseFloat(rootEl.style && rootEl.style.width);
        const h = parseFloat(rootEl.style && rootEl.style.height);
        if (!(w > 0) || !(h > 0)) return false;
      }
      if (win && typeof win.getComputedStyle === 'function') {
        try {
          const cs = win.getComputedStyle(rootEl);
          if (cs) {
            if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
            if (cs.opacity !== undefined && cs.opacity !== '' && Number(cs.opacity) === 0) return false;
          }
        } catch {}
      }
      return true;
    }

    function renderNotice(show, text) {
      if (!noteEl) return;
      const visible = !!show;
      if (noteEl.hidden === visible) noteEl.hidden = !visible;
      if (visible && text && noteEl.textContent !== text) noteEl.textContent = text;
    }

    function renderPreview() {
      if (!previewEl) return;
      const size = clampSize(settings.cursorSize);
      const color = normalizeColor(settings.cursorColor);
      const pKey = `${settings.cursor}|${settings.cursorStroke}|${size}|${color}`;
      if (previewKey !== pKey) {
        previewKey = pKey;
        previewEl.innerHTML = svgMarkup(settings.cursor, settings.cursorStroke, size, color);
        setClass(stageEl, 'cursor-custom-on', settings.cursor !== 'system');
      }
    }

    function renderMarker(active, phase) {
      if (!rootEl) return;
      const wantHidden = !active;
      if (rootEl.hidden !== wantHidden) rootEl.hidden = wantHidden;
      if (!active) { markShown = false; revealedFrame = -1; }
      else if (!markShown) { markShown = true; revealedFrame = frameCount; }
      const state = active ? phase : 'off';
      if (rootEl.dataset && rootEl.dataset.state !== state) rootEl.dataset.state = state;
      if (!active) return;
      const size = clampSize(settings.cursorSize);
      const box = Math.round(MARK_BOX * size * 100) / 100;
      const bw = box + 'px';
      const bm = (-box / 2) + 'px 0 0 ' + (-box / 2) + 'px';
      if (rootEl.style.width !== bw) rootEl.style.width = bw;
      if (rootEl.style.height !== bw) rootEl.style.height = bw;
      if (rootEl.style.margin !== bm) rootEl.style.margin = bm;
      const color = normalizeColor(settings.cursorColor);
      const key = `${settings.cursor}|${settings.cursorStroke}|${size}|${color}`;
      if (markKey !== key) {
        markKey = key;
        rootEl.innerHTML = `<svg viewBox="0 0 32 32" style="width:100%;height:100%;display:block" aria-hidden="true">${glyphMarkup(settings.cursor, settings.cursorStroke, color)}</svg>`;
      }
      if (point) {
        const t = `translate3d(${Math.round(point.x * 2) / 2}px, ${Math.round(point.y * 2) / 2}px, 0)`;
        if (markTransform !== t) {
          markTransform = t;
          rootEl.style.transform = t;
        }
      }
    }

    function evaluate() {
      const style = settings.cursor;
      if (style !== 'dot' && style !== 'paw') return { active: false, wantLease: false, phase: 'system', reason: 'system' };
      if (!rootEl) return { active: false, wantLease: false, phase: 'system', reason: 'system' }; // never hide without a marker element
      if (closed || (doc && (doc.hidden || doc.visibilityState === 'hidden'))) return { active: false, wantLease: false, phase: 'suspended', reason: 'hidden' };
      if (isBlocked()) return { active: false, wantLease: false, phase: 'suspended', reason: 'panel' };
      if (!point) return { active: false, wantLease: false, phase: 'suspended', reason: 'nopoint' };
      if (!inViewport(point.x, point.y, getWidth(), getHeight())) return { active: false, wantLease: false, phase: 'suspended', reason: 'offscreen' };
      if (!desk) return { active: true, wantLease: false, phase: 'web', reason: '' };
      // Windows desktop (or unsupported desktop OS): arrow + marker, zero native hide IPC.
      if (os !== 'mac') return { active: true, wantLease: false, phase: 'arrow', reason: 'windows' };
      // Mac in background: Quartz hide is not allowed; keep arrow + marker until cursor:front.
      if (!front) return { active: true, wantLease: false, phase: 'arrow', reason: 'background' };
      if (leaseHeld) {
        return { active: true, wantLease: true, phase: 'held', reason: '' };
      }
      if (fallback) return { active: true, wantLease: true, phase: 'fallback', reason: '' };
      return { active: true, wantLease: true, phase: 'pending', reason: '' };
    }

    const needsRelease = () => lastTrueSeq > lastFalseSeq;

    function sendNative(active) {
      if (!desk || !invoke) return Promise.resolve();
      const epoch = leaseEpoch;
      const seq = ++opSeq;
      if (active) { lastTrueSeq = seq; pendingTrue++; lastLeaseSentAt = now(); }
      else { lastFalseSeq = seq; pendingFalse++; }
      const job = async () => {
        let res;
        let ok = true;
        try {
          res = await invoke('cursor', { active });
        } catch (err) {
          ok = false;
          if (opt.debugError && typeof console !== 'undefined') console.error('cursor invoke failed', err);
        }
        if (active) {
          pendingTrue = Math.max(0, pendingTrue - 1);
          const stillWanted = wantLease && !closed && epoch === leaseEpoch;
          if (res === true && stillWanted) {
            leaseHeld = true;
            fallback = false;
            backoff = BACKOFF_START;
            nextAttemptAt = 0;
            lastLeaseOkAt = now();
            lastLeaseSentAt = now();
            noticeUntil = 0;
          } else {
            // Any non-true or stale lease result means we no longer hold it.
            leaseHeld = false;
            if (res !== true || !ok) {
              if (stillWanted) {
                const wasFallback = fallback;
                fallback = true;
                const delay = backoff;
                backoff = Math.min(BACKOFF_MAX, backoff * 2);
                nextAttemptAt = now() + delay;
                if (!wasFallback) {
                  noticeText = ok
                    ? '暂时隐藏不了原指针，先保留箭头和小标记，会自动再试'
                    : '指针连接断了一下，先保留箭头和小标记，会自动再试';
                  noticeUntil = now() + NOTICE_MS;
                }
                // Best-effort cleanup after an unknown IPC failure; FIFO keeps it after this call.
                if (!ok && needsRelease()) sendNative(false);
              }
            }
            // If res === true but no longer wanted, the queued active:false restores it via sync().
          }
        } else {
          pendingFalse = Math.max(0, pendingFalse - 1);
          leaseHeld = false;
        }
        sync();
      };
      ipcTail = ipcTail.then(job, job);
      return ipcTail;
    }

    function ensureReleased() {
      if (needsRelease()) sendNative(false);
    }

    function startLoop() {
      if (loopHandle !== null || destroyed || closed || !desk) return;
      loopHandle = raf(tick);
    }

    function stopLoop() {
      if (loopHandle === null) return;
      caf(loopHandle);
      loopHandle = null;
    }

    function tick() {
      loopHandle = null;
      if (destroyed || closed) return;
      frameCount++;
      const t = now();
      sync({ fromTick: true });
      if (wantLease && leaseHeld && pendingTrue === 0 && t - lastLeaseSentAt >= LEASE_INTERVAL && isMarkerHealthy()) {
        sendNative(true);
      } else if (wantLease && !leaseHeld && fallback && pendingTrue === 0 && t >= nextAttemptAt && isMarkerHealthy()) {
        sendNative(true);
      }
      if (noticeUntil && t >= noticeUntil) {
        noticeUntil = 0;
        renderNotice(false, '');
      }
      if (wantLease || noticeUntil) startLoop();
    }

    function sync() {
      if (destroyed) return;
      const ev = evaluate();
      // Update marker DOM first so the health check below sees real visibility and size.
      renderMarker(ev.active, ev.phase);
      if (ev.active && desk) {
        const healthy = isMarkerHealthy();
        if (!healthy) {
          markerHealthy = false;
          revealedFrame = -1; // require one fresh painted healthy frame after recovery
          ev.reason = 'marker-hidden';
          if (leaseHeld) {
            ev.phase = 'suspended';
            ev.wantLease = false; // immediately release the lease below
          } else {
            if (ev.phase !== 'fallback') ev.phase = 'pending';
          }
        } else if (!markerHealthy) {
          markerHealthy = true;
          revealedFrame = frameCount; // starts counting after this frame's paint
        }
      }
      const prevWant = wantLease;
      wantLease = ev.wantLease;

      if (!wantLease) {
        if (prevWant || leaseHeld) leaseEpoch++;
        leaseHeld = false;
        fallback = false;
        backoff = BACKOFF_START;
        nextAttemptAt = 0;
        noticeUntil = 0;
        ensureReleased();
      }

      renderPreview();
      // Pure web CSS hiding applies ONLY while the custom marker is visible and active.
      // Desktop mode relies solely on the native lease and never sets cursor:none.
      setClass(bodyEl, 'cursor-draw', !desk && ev.active);
      setClass(bodyEl, 'cursor-custom', ev.active);

      if (ev.phase !== lastPhase || ev.reason !== lastReason) {
        lastPhase = ev.phase;
        lastReason = ev.reason;
        if (ev.phase !== 'fallback' && ev.phase !== 'web' && ev.phase !== 'held') noticeUntil = 0;
      }
      if (hintEl) {
        const text = hintText(ev.phase, ev.reason);
        if (hintEl.textContent !== text) hintEl.textContent = text;
      }
      renderNotice(noticeUntil > now(), noticeText);

      if (ev.wantLease && desk) {
        // Before the first active:true hide, let the marker paint at least one frame.
        const painted = revealedFrame >= 0 && frameCount > revealedFrame;
        if (!leaseHeld && !fallback && pendingTrue === 0 && !closed && painted && isMarkerHealthy()) {
          sendNative(true);
        }
        startLoop();
      } else if (noticeUntil) {
        startLoop();
      } else {
        // Arrow+marker states (Windows / background) never spin an idle rAF loop.
        stopLoop();
      }
      return ev;
    }

    function move(x, y) {
      if (destroyed) return;
      const nx = Number(x), ny = Number(y);
      if (!Number.isFinite(nx) || !Number.isFinite(ny)) return;
      point = { x: nx, y: ny };
      sync();
    }

    function leave() {
      if (destroyed) return;
      point = null;
      sync();
    }

    // Explicit user change of cursor settings resets backoff and allows a fresh try.
    function userChanged() {
      if (destroyed) return;
      backoff = BACKOFF_START;
      nextAttemptAt = 0;
      fallback = false;
      noticeUntil = 0;
      markKey = '';
      sync();
    }

    // Size/stroke slider preview refresh without touching lease backoff.
    function previewOnly() {
      markKey = '';
      sync();
    }

    // Handle native app foreground transitions. Duplicate messages are no-ops so
    // repeated events never cause extra IPC, notice popups or retry loops.
    function applyFront(next) {
      if (destroyed) return;
      if (front === next) return;
      front = next;
      noticeUntil = 0;
      renderNotice(false, '');
      if (!front) {
        // Background: release immediately and never re-acquire until cursor:front.
        wantLease = false;
        fallback = false;
        backoff = BACKOFF_START;
        nextAttemptAt = 0;
      } else {
        // Back in foreground: a fresh attempt with clean backoff and painted marker check.
        leaseEpoch++;
        leaseHeld = false;
        fallback = false;
        backoff = BACKOFF_START;
        nextAttemptAt = 0;
        revealedFrame = frameCount; // re-confirm one freshly painted marker frame before hiding
      }
      sync();
    }
    function setForeground(value) { applyFront(!!value); }
    function frontMessage(msg) {
      if (msg === 'cursor:front' || msg === 'front' || (msg && typeof msg === 'object' && (msg.t === 'cursor:front' || msg.type === 'cursor:front'))) applyFront(true);
      else if (msg === 'cursor:back' || msg === 'back' || (msg && typeof msg === 'object' && (msg.t === 'cursor:back' || msg.type === 'cursor:back'))) applyFront(false);
    }

    function onVisibility() { sync(); }
    function onPointerMove(e) {
      if (e && Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) move(e.clientX, e.clientY);
    }
    function onPageHide() {
      closed = true;
      stopLoop();
      // Best-effort immediate native restore on page unload; not queued behind pending IPC.
      if (desk && invoke && needsRelease()) {
        try {
          const p = invoke('cursor', { active: false });
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch {}
      }
      lastFalseSeq = ++opSeq;
      leaseHeld = false;
      wantLease = false;
      setClass(bodyEl, 'cursor-draw', false);
      setClass(bodyEl, 'cursor-custom', false);
      if (rootEl) rootEl.hidden = true;
      renderNotice(false, '');
    }
    function onPageShow() {
      closed = false;
      sync();
    }
    function onLeaveWindow(e) {
      if (e && e.relatedTarget) return;
      leave();
    }

    function placePreview(px, py) {
      if (!previewEl || !previewEl.style) return;
      if (px === null || px === undefined) {
        previewEl.style.left = '50%';
        previewEl.style.top = '50%';
      } else {
        previewEl.style.left = px + 'px';
        previewEl.style.top = py + 'px';
      }
      previewEl.style.transform = 'translate(-50%, -50%)';
    }
    function onStageMove(e) {
      if (!stageEl || !stageEl.getBoundingClientRect) return;
      const r = stageEl.getBoundingClientRect();
      placePreview(Math.max(14, Math.min(r.width - 14, e.clientX - r.left)), Math.max(14, Math.min(r.height - 14, e.clientY - r.top)));
    }
    function onStageLeave() { placePreview(null); }

    function attach() {
      if (attached) return;
      attached = true;
      if (doc && doc.addEventListener) {
        doc.addEventListener('visibilitychange', onVisibility);
        doc.addEventListener('mouseleave', onLeaveWindow);
        doc.addEventListener('mouseout', onLeaveWindow);
      }
      if (win && win.addEventListener) {
        win.addEventListener('pointermove', onPointerMove, { passive: true });
        win.addEventListener('pagehide', onPageHide);
        win.addEventListener('pageshow', onPageShow);
        win.addEventListener('resize', onVisibility);
      }
      if (stageEl && stageEl.addEventListener) {
        stageEl.addEventListener('pointermove', onStageMove);
        stageEl.addEventListener('pointerleave', onStageLeave);
      }
      sync();
    }

    function dispose() {
      if (destroyed) return;
      onPageHide();
      destroyed = true;
      stopLoop();
      if (doc && doc.removeEventListener) {
        doc.removeEventListener('visibilitychange', onVisibility);
        doc.removeEventListener('mouseleave', onLeaveWindow);
        doc.removeEventListener('mouseout', onLeaveWindow);
      }
      if (win && win.removeEventListener) {
        win.removeEventListener('pointermove', onPointerMove);
        win.removeEventListener('pagehide', onPageHide);
        win.removeEventListener('pageshow', onPageShow);
        win.removeEventListener('resize', onVisibility);
      }
      if (stageEl && stageEl.removeEventListener) {
        stageEl.removeEventListener('pointermove', onStageMove);
        stageEl.removeEventListener('pointerleave', onStageLeave);
      }
    }

    placePreview(null);
    sync();

    return {
      move,
      leave,
      sync,
      userChanged,
      previewOnly,
      setForeground,
      frontMessage,
      attach,
      dispose,
      getState() {
        const ev = evaluate();
        return {
          phase: ev.phase,
          reason: ev.reason,
          active: ev.active,
          wantLease,
          leaseHeld,
          markerVisible: !!(rootEl && !rootEl.hidden),
          front,
          os,
          fallback,
          pendingTrue,
          pendingFalse,
          lastLeaseAt: lastLeaseOkAt,
          lastLeaseSentAt,
          nextAttemptAt,
          backoff,
          point: point ? { ...point } : null,
          cssHidden: false,
        };
      },
    };
  }

  return {
    CURSOR_STYLES,
    CURSOR_STROKES,
    SIZE_MIN,
    SIZE_MAX,
    COLOR_DEFAULT,
    COLOR_PRESETS,
    LEASE_INTERVAL,
    BACKOFF_START,
    BACKOFF_MAX,
    NOTICE_MS,
    MARK_BOX,
    isCursorColor,
    normalizeColor,
    normalizeSettings,
    normalizeCursorSettings: normalizeSettings,
    inViewport,
    physicalToCss,
    glyphMarkup,
    svgMarkup,
    createController,
  };
});
