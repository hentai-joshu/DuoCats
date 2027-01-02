// Effects around the cat: sleeping z, hearts, purr waves, stars and the speech bubble.
(function () {
  'use strict';

  // --- Effects, drawn in cat units with y pointing down and the origin under the body.
  const INK = '#1c211d', PAPER = '#fbfaf6', AMBER = '#f0b63a', ROSE = '#f27d92';
  const bump = (t, a, b) => Math.min(1, t / a, (1 - t) / b);

  function sticker(g, path, fill) {
    g.lineJoin = 'round';
    g.strokeStyle = PAPER;
    g.lineWidth = 4;
    g.stroke(path);
    g.fillStyle = fill;
    g.fill(path);
  }
  const HEART = new Path2D('M0 6C-9 0 -7 -7 -3.500 -7C-1.500 -7 0 -5 0 -4C0 -5 1.500 -7 3.500 -7C7 -7 9 0 0 6Z');
  const STAR = new Path2D('M0 -6L1.800 -2L6 -1.800L2.700 1L3.800 5.200L0 2.800L-3.800 5.200L-2.700 1L-6 -1.800L-1.800 -2Z');
  const ANGER = new Path2D('M-8 -3C-4 -3 -3 -4 -3 -8M3 -8C3 -4 4 -3 8 -3M8 3C4 3 3 4 3 8M-3 8C-3 4 -4 3 -8 3'), DROP = new Path2D('M0 -8C4 -2 6 1 6 4C6 8 3 10 0 10C-3 10 -6 8 -6 4C-6 1 -4 -2 0 -8Z');
  const BUBBLE = new Path2D('M-21 -1C-21 -10 -11 -13 1 -13C13 -13 22 -9 22 0C22 9 12 12 2 12C0 12 -2 12 -4 11.700C-6 15 -9 18 -13 19C-11 16 -11 13 -11 10.500C-17 8 -21 5 -21 -1Z');

  function drawFx(g, f, side, clock, head) {
    if (f.sleep > 0.6) {
      // WebKit caches font instances by size. Animate the transform, not the font descriptor.
      g.save();
      g.font = '800 18px system-ui, sans-serif';
      g.textAlign = 'center';
      g.lineJoin = 'round';
      g.strokeStyle = PAPER;
      g.fillStyle = INK;
      for (let i = 0; i < 3; i++) {
        const t = (clock * 0.38 + i / 3) % 1;
        g.save();
        g.globalAlpha = Math.max(0, bump(t, 0.2, 0.4)) * (f.sleep - 0.6) / 0.4;
        const x = -side * (14 + t * 20 + Math.sin(t * 7) * 3), y = -56 - t * 40;
        const scale = (1 + t) / 2;
        g.translate(x, y);
        g.scale(scale, scale);
        g.lineWidth = 3.5 / scale;
        g.strokeText('z', 0, 0);
        g.fillText('z', 0, 0);
        g.restore();
      }
      g.restore();
    }
    if (f.hearts > 0.01) {
      for (let i = 0; i < 4; i++) {
        const t = (clock * 0.62 + i / 4) % 1;
        g.save();
        g.globalAlpha = Math.max(0, bump(t, 0.2, 0.35)) * f.hearts;
        g.translate((i % 2 ? 1 : -1) * (31 + i * 5 + Math.sin(t * 6 + i) * 4), -58 - t * 48);
        g.rotate(Math.sin(t * 5 + i) * 0.25);
        const k = 0.65 + t * 0.45;
        g.scale(k, k);
        sticker(g, HEART, ROSE);
        g.restore();
      }
    }
    if (f.purr > 0.01) {
      g.strokeStyle = INK;
      g.lineCap = 'round';
      g.lineWidth = 1.7;
      for (const s of [-1, 1]) for (let i = 0; i < 2; i++) {
        g.globalAlpha = f.purr * (0.55 - i * 0.22) * (0.6 + 0.4 * Math.sin(clock * 30 + i * 2));
        g.beginPath();
        g.ellipse(s * (38 + i * 6), -34, 13, 18, 0, s > 0 ? -0.6 : Math.PI - 0.6, s > 0 ? 0.6 : Math.PI + 0.6);
        g.stroke();
      }
    }
    if (f.hiss > 0.01) { // a blast from the mouth
      g.strokeStyle = INK; g.lineCap = 'round';
      const x = f.way * 30 + head[0], y = -head[1] + 9;
      for (let i = -2; i <= 2; i++) {
        const a = i * 0.27, t = (clock * 5 + i * 0.37 + 9) % 1, r0 = 8 + t * 9, r1 = r0 + 12 - Math.abs(i) * 2.4;
        for (const [w, c] of [[6, PAPER], [2.4, INK]]) { g.globalAlpha = f.hiss * (1 - t * 0.6); g.lineWidth = w; g.strokeStyle = c; g.beginPath(); g.moveTo(x + f.way * Math.cos(a) * r0, y + Math.sin(a) * r0); g.lineTo(x + f.way * Math.cos(a) * r1, y + Math.sin(a) * r1); g.stroke(); }
      }
    }
    if (f.howl > 0.01) { // long waves
      g.lineCap = 'round';
      const x = f.way * 26 + head[0], y = -head[1] + 7;
      for (let i = 0; i < 3; i++) {
        const t = (clock * 1.5 + i / 3) % 1, r = 8 + t * 30;
        for (const [w, c] of [[5.5, PAPER], [2.2, INK]]) { g.globalAlpha = f.howl * Math.sin(t * Math.PI); g.lineWidth = w; g.strokeStyle = c; g.beginPath(); g.ellipse(x, y, r * 0.8, r, 0, f.way > 0 ? -0.55 : Math.PI - 0.55, f.way > 0 ? 0.55 : Math.PI + 0.55); g.stroke(); }
      }
    }
    if (f.stars > 0.01) {
      for (let i = 0; i < 5; i++) {
        const a = clock * 3.6 + i * Math.PI * 0.4;
        g.save();
        g.globalAlpha = f.stars * (Math.sin(a) > -0.2 ? 1 : 0.45);
        g.translate(head[0] * 0.7 + Math.cos(a) * 27, Math.min(-head[1] - 32, -66) + Math.sin(a) * 8);
        g.rotate(Math.sin(a * 2) * 0.4);
        const k = 0.75 + Math.sin(a) * 0.2;
        g.scale(k, k);
        sticker(g, STAR, AMBER);
        g.restore();
      }
    }
    // Beside the head: cross (four short bows), a drop of embarrassment, a question.
    for (const kind of ['anger', 'drop', 'huh']) {
      const w = f[kind] || 0;
      if (w < 0.01) continue;
      const s = f.markSide || (head[0] < 0 ? 1 : -1), k = Math.min(1.15, w * 1.15) * (kind === 'anger' ? 1 + 0.1 * Math.sin(clock * 16) : 1);
      g.save();
      g.globalAlpha = Math.min(1, w * 3);
      g.translate(head[0] + s * 25, -head[1] - (kind === 'anger' ? 21 : 29) + (kind === 'drop' ? 5 * w : 0));
      g.scale(k, k);
      if (kind === 'anger') for (const [width, c] of [[7, PAPER], [3.3, '#dc3440']]) { g.strokeStyle = c; g.lineWidth = width; g.lineCap = 'round'; g.stroke(ANGER); }
      else if (kind === 'drop') sticker(g, DROP, '#58b4e0');
      else { g.rotate(0.12 * Math.sin(clock * 5)); g.font = '900 24px "Arial Rounded MT Bold", "Trebuchet MS", sans-serif'; g.textAlign = 'center'; g.lineJoin = 'round'; g.lineWidth = 5; g.strokeStyle = PAPER; g.strokeText('?', 0, 6); g.fillStyle = INK; g.fillText('?', 0, 6); }
      g.restore();
    }
    if (f.meow > 0.01) {
      g.save();
      g.globalAlpha = Math.min(1, f.meow * 1.6);
      g.translate(head[0] + 14, -head[1] - 56);
      const k = 0.55 + f.meow * 0.5;
      g.scale(k, k);
      g.rotate(-0.05 + Math.sin(clock * 34) * 0.018);
      g.fillStyle = '#fff';
      g.fill(BUBBLE);
      g.strokeStyle = INK;
      g.lineWidth = 2;
      g.stroke(BUBBLE);
      g.fillStyle = INK;
      g.textAlign = 'center';
      g.font = '800 15px "Microsoft YaHei UI", "PingFang SC", sans-serif';
      g.fillText('喵！', 3, 5);
      g.restore();
    }
    g.globalAlpha = 1;
  }

  window.CatFx = { INK, drawFx };
})();
