const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

test('sleep symbols reuse one font while position, size and stroke stay animated', () => {
  const window = {};
  vm.runInNewContext(fs.readFileSync(require.resolve('../src/fx.js'), 'utf8'), { window, Path2D: class {} });
  const fonts = new Set(), stack = [];
  let state = { scale: 1 }, n = 0, clock = 0;
  const g = {
    save() { stack.push({ ...state }); }, restore() { state = stack.pop(); },
    set font(v) { fonts.add(v); state.px = Number(/([\d.]+)px/.exec(v)[1]); },
    set lineWidth(v) { state.width = v; },
    translate(x, y) { state.y = y; }, scale(x, y) { assert.equal(x, y); state.scale *= x; },
    strokeText() { assert.ok(Math.abs(state.width * state.scale - 3.5) < 1e-6); },
    fillText(text) {
      const t = (clock * .38 + (n++ % 3) / 3) % 1;
      assert.equal(text, 'z');
      assert.ok(Math.abs(state.scale * state.px - (9 + t * 9)) < 1e-6);
      assert.ok(Math.abs(state.y - (-56 - t * 40)) < 1e-6);
    },
  };
  for (let i = 0; i < 3600; i++) {
    clock = i * .016751;
    window.CatFx.drawFx(g, { sleep: 1 }, 1, clock, [0, 0]);
    assert.equal(stack.length, 0);
  }
  assert.equal(n, 10800);
  assert.equal(fonts.size, 1);
});
