'use strict';
// 0.4.0 双人桌面足球与中键蓄力：在 vm 里真实加载 soccer.js / world.js / partner.js 跑物理与陪练 AI，
// 再从 main.js 源码断言中键协议（b1 按下 / u1 松开）、网络报文、菜单与绘制接线，避免只做易碎的正则匹配。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const main = read('src/main.js');
const things = read('src/things.js');
const SOCCER = read('src/soccer.js');
const WORLD = read('src/world.js');
const PARTNER = read('src/partner.js');

const W = 1280;
const H = 720;
const plain = (v) => JSON.parse(JSON.stringify(v));
const idle = () => [{ x: 0, y: 0 }, { x: 0, y: 0 }];
const off = () => [{ x: -600, y: -600 }, { x: -600, y: -600 }];

// 固定随机数，让陪练的瞄准角与射门距离阈值可复现（沿用 tests/motion.test.cjs 的做法）。
function fixedMath(random) {
  const m = Object.create(Math);
  m.random = () => random;
  return m;
}

function playEnv(random = 0.37) {
  const sandbox = { Math: fixedMath(random) };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(SOCCER, sandbox, { filename: 'soccer.js' });
  vm.runInContext(WORLD, sandbox, { filename: 'world.js' });
  const events = [];
  const world = sandbox.World.create((e) => events.push(e));
  Object.assign(world.field, { l: 0, r: W, top: 0, sky: 0 });
  vm.runInContext(PARTNER, sandbox, { filename: 'partner.js' });
  return { sandbox, world, events, api: sandbox.CatSoccer, Partner: sandbox.Partner };
}

test('足球模块：CatSoccer 与 World 暴露约定接口', () => {
  const { sandbox, api, world } = playEnv();
  assert.equal(typeof api.create, 'function');
  assert.equal(api.NEED, 5, '先到 5 球结束');
  for (const k of ['r', 'slide', 'deep', 'half', 'post', 'kick', 'trap', 'lost', 'most']) {
    assert.equal(typeof api.YARN[k], 'number', `YARN.${k} 是数字`);
  }
  assert.equal(sandbox.World.YARN, api.YARN, 'World 复用同一份 YARN 常量');
  assert.equal(world.state.yarn, null);
  assert.deepEqual(plain(world.state.score), [0, 0]);
  assert.deepEqual(plain(world.field), { l: 0, r: W, top: 0, sky: 0 });
  for (const k of ['step', 'kick', 'heard']) assert.equal(typeof world.ahead[k], 'function', `ahead.${k}`);
});

test('球与旧物品共存：rope / paper / yarn 各自独立放下', () => {
  const { world, events } = playEnv();
  world.request(0, { t: 'drop', kind: 'rope' });
  world.request(0, { t: 'drop', kind: 'paper', text: '你好', at: 1 });
  world.request(0, { t: 'drop', kind: 'yarn' });
  assert.ok(world.state.rope, '红线仍在');
  assert.ok(world.state.ball, '纸团仍在');
  assert.ok(world.state.yarn, '毛线球已放下');
  assert.equal(world.state.yarn.by, 0);
  assert.deepEqual(plain(world.state.yarn.joined), [true, false], '只有放下的人算已加入');
  assert.deepEqual(events.filter((e) => e.e === 'drop').map((e) => e.kind), ['rope', 'paper', 'yarn']);
  world.drop();
  assert.equal(world.state.rope, null);
  assert.equal(world.state.yarn, null);
  assert.deepEqual(plain(world.state.score), [0, 0]);
});

test('足球物理：球滚进右侧球门给 0 号记分并播报 goal', () => {
  const { world, events } = playEnv();
  world.request(0, { t: 'drop', kind: 'yarn' });
  const ball = world.state.yarn;
  Object.assign(ball, { z: 0, vz: 0, vx: 1200, vy: 0, feet: -1 });
  let frames = 0;
  // 0 号猫守左门、攻右门：球过右门线给 score[0] 加分（things.goals 把双方比分挂在各自守的门上方）。
  while (world.state.score[0] === 0 && frames++ < 600) world.step(1 / 60, idle(), off(), [false, false], [1, 1]);
  assert.ok(frames < 600, '球在 10 秒内滚到球门');
  assert.deepEqual(plain(world.state.score), [1, 0]);
  const goal = events.find((e) => e.e === 'goal');
  assert.ok(goal, '发出 goal 事件');
  assert.equal(goal.side, 1);
  assert.equal(goal.who, 0, '进右侧球门算 0 号得分');
  assert.equal(goal.end, false);
  assert.equal(world.state.yarn.goal, 1);
});

test('左键射门：kick 给球朝前方向的速度、报 hit 并进入冷却', () => {
  const { world, events } = playEnv();
  world.request(0, { t: 'drop', kind: 'yarn' });
  const ball = world.state.yarn;
  Object.assign(ball, { x: 600, y: 360, z: 0, vz: 0, vx: 0, vy: 0, cool: 0, guard: 0, feet: -1, rest: 0 });
  ball.joined = [true, true];
  const body = [{ x: 560, y: 360 }, { x: -600, y: -600 }];
  world.step(1 / 60, [{ x: 560, y: 360 }, { x: -600, y: -600 }], body, [true, true], [1, 1]);
  world.request(0, { t: 'kick', vx: 1000, vy: 0 });
  assert.ok(events.some((e) => e.e === 'hit' && e.who === 0), '报出 hit');
  assert.ok(ball.vx > 500, `球被踢向右侧：${ball.vx}`);
  assert.equal(ball.feet, -1, '踢出后脚离开球');
  world.request(0, { t: 'kick', vx: 1000, vy: 0 });
  assert.equal(events.filter((e) => e.e === 'hit').length, 1, '冷却内不能连踢');
});

test('联机清洗：applyRemote 只接受合法的 yarn 与 score', () => {
  const { world } = playEnv();
  world.applyRemote({ score: [9, -3], yarn: { id: 4, by: 7, joined: [1, 0], x: 9e9, y: -9e9, z: 1e9, vx: 9e9, feet: 5, from: 2, k: 12.5 } });
  assert.deepEqual(plain(world.state.score), [5, 0], '比分夹到 0..NEED');
  const y = world.state.yarn;
  assert.equal(y.id, 4);
  assert.equal(y.by, 0, 'by 只认 0/1');
  assert.deepEqual(plain(y.joined), [true, false]);
  assert.equal(y.x, W + 2000);
  assert.equal(y.y, -2000);
  assert.equal(y.vx, 3000);
  assert.equal(y.feet, -1, '非法 feet 归 -1');
  assert.equal(y.from, -1);
  assert.equal(y.k, 12.5, '踢球序号保留给预测去重');
  world.applyRemote({ yarn: 'nope', score: 'nope' });
  assert.equal(world.state.yarn, null);
  assert.deepEqual(plain(world.state.score), [0, 0]);
});

test('联机打包：pack 带上 yarn 与比分供 host 广播', () => {
  const { world } = playEnv();
  world.request(1, { t: 'drop', kind: 'yarn' });
  world.state.yarn.x = 111.456;
  world.state.score = [2, 3];
  const p = plain(world.pack());
  assert.equal(p.yarn.x, 111.46, '浮点保留两位');
  assert.equal(p.yarn.by, 1);
  assert.deepEqual(p.score, [2, 3]);
});

test('陪练 AI：加入这局并朝自己进攻的球门射门', () => {
  const { world, Partner } = playEnv();
  world.request(0, { t: 'drop', kind: 'yarn' });
  const ball = world.state.yarn;
  Object.assign(ball, { x: 200, y: 360, z: 0, vz: 0, vx: 0, vy: 0, cool: 0, guard: 0, rest: 0, feet: 1, from: -1, goal: -1 });
  ball.joined = [true, false];
  const sent = [];
  const bot = Partner.create(1, (slot, m) => { sent.push({ slot, t: m.t }); world.request(slot, m, true); });
  bot.p.x = 250;
  bot.p.y = 360;
  const still = { x: -600, y: -600 };
  const input = [{ x: -600, y: -600 }, { x: bot.p.x, y: bot.p.y }];
  let kicked = false;
  let vxAtKick = 0;
  for (let i = 0; i < 240; i++) {
    bot.update(1 / 60, { ...world.state, field: world.field }, [{ x: 0, y: 0 }, { x: 0, y: 0 }], [still, bot.p]);
    input[1].x = bot.p.x;
    input[1].y = bot.p.y;
    world.step(1 / 60, input, [still, bot.p], [true, true], [1, 1]);
    if (!kicked && sent.some((m) => m.t === 'kick')) {
      kicked = true;
      vxAtKick = world.state.yarn ? world.state.yarn.vx : 0;
    }
  }
  assert.ok(sent.some((m) => m.t === 'join' && m.slot === 1), '陪练会加入这局');
  assert.ok(kicked, '陪练会射门');
  assert.ok(vxAtKick < 0, `球朝 slot 1 的球门（左侧）飞：${vxAtKick}`);
});

test('陪练 AI：缺 field 时足球分支不启动（曾只传 world.state）', () => {
  const { world, Partner } = playEnv();
  world.request(0, { t: 'drop', kind: 'yarn' });
  const sent = [];
  const bot = Partner.create(1, (slot, m) => { sent.push(m.t); world.request(slot, m, true); });
  const start = plain(bot.p);
  for (let i = 0; i < 120; i++) bot.update(1 / 60, world.state, [{ x: 0, y: 0 }, { x: 0, y: 0 }], [{ x: -600, y: -600 }, bot.p]);
  assert.deepEqual(sent, []);
  assert.deepEqual(plain(bot.p), start, '没有球场就不动');
});

test('main.js：陪练拿到 world.field，足球 AI 才会跑起来', () => {
  assert.match(main, /bot\.update\(dt, \{ \.\.\.world\.state, field: world\.field \}/);
  assert.match(main, /const ABLE = 2;/);
});

test('main.js：中键 b1 蓄力、u1 出手，指针事件双通道去重', () => {
  assert.match(main, /if \(m === 'b1'\) \{/);
  assert.match(main, /if \(!aim\) \{ if \(!lieInWait\(\)\) middleFeedback\(\); else aim\.here = false; \}/);
  assert.match(main, /if \(m === 'u1'\) \{ letFly\(\); return; \}/);
  assert.match(main, /if \(e\.button === 1\) \{\n\s+if \(!ui\) \{ e\.preventDefault\(\); if \(!aim && lieInWait\(\)\) aim\.here = true; \}/);
  assert.match(main, /if \(aim && \(n !== 'pointerup' \|\| e\.button === 1\)\) \{/);
  assert.match(main, /if \(n === 'pointerup'\) letFly\(\); else giveUp\(\);/);
  assert.match(main, /if \(aim \|\| clock - lastFlyAt < 0\.3\) return;/, '出手后短暂屏蔽中键提示');
});

test('main.js：蓄力与射门对绘制、手绘、工作模式互斥', () => {
  const lie = main.slice(main.indexOf('function lieInWait()'), main.indexOf('function giveUp()'));
  assert.ok(lie.length > 0, '找到 lieInWait');
  for (const guard of ['paintSession', "set.mode === 'work'", 'hand', 'dangle', 'hold', 'press', 'gone', 'wish.open', 'c.cover', 'c.holds']) {
    assert.ok(lie.includes(guard), `lieInWait 拒绝 ${guard}`);
  }
  assert.match(main, /if \(aim\) giveUp\(\);/, '点击先取消蓄力');
  assert.match(main, /if \(w\.yarn\) \{ ask\(\{ t: 'kick', \.\.\.swing\(\) \}\); return; \}/, '有球时左键改为射门');
  assert.match(main, /try \{ giveUp\(\); \} catch \{\}/, '打开绘制编辑器前先收掉蓄力');
});

test('main.js：足球联机接线（能力位、req 报文、进球清洗）', () => {
  assert.match(main, /v: ABLE \}\)/, '握手带上能力位');
  assert.match(main, /peerAble = m\.v \? fin\(m\.v, 1, 99, 1\) : 1;/);
  assert.match(main, /net\.send\(\{ t: 'req', m \}\);/);
  assert.match(main, /m\.k = \+\+kicks;/);
  assert.match(main, /world\.ahead\.kick\(me, m, guess\)/);
  assert.match(main, /peerAble >= 2 \? \{ t: 'touch', how: 'pounce'/);
  assert.match(main, /case 'goal': return raw\.side === 0 \|\| raw\.side === 1 \? \{ e: 'goal', side: raw\.side, who: 1 - raw\.side, end: !!raw\.end \} : null;/);
  assert.match(main, /case 'drop': return \(raw\.kind === 'rope' \|\| raw\.kind === 'paper' \|\| raw\.kind === 'yarn'\)/);
  assert.match(main, /T\.net\[ev\.side\] = 1;/);
});

test('main.js：菜单里足球与旧物品并列，占用时置灰', () => {
  assert.match(main, /const OWN = \[\['rope', '红线'\], \['paper', '纸团'\], \['blanket', '毯子'\], \['yarn', '足球'\], \['set', '设置'\]\];/);
  assert.match(main, /off\('yarn', !reachable\(\) \|\| !!w\.yarn \|\| peer && peerAble < 2\);/);
  assert.match(main, /走过去就能推着跑，左键射门，碰到球就能断/);
});

test('main.js 与 things.js：球场与球门的绘制接线', () => {
  assert.match(main, /if \(goalShow > 0\.01\) T\.rink\(under2d, world\.field, goalShow\);/);
  assert.match(main, /if \(goalShow > 0\.01\) T\.goals\(g, world\.field, goalShow, dt, w\.score \|\| \[0, 0\], clock, pop\);/);
  assert.match(main, /function drawYarn\(dt, g\)/);
  assert.match(things, /function yarn\(\)/);
  assert.match(things, /function rink\(g, f, show\)/);
  assert.match(things, /function goals\(g, f, show, dt, score, clock, pop = \[0, 0\]\)/);
  assert.match(things, /window\.Things = \{ rope, gauge, paper, cloth, yarn, rink, goals, net, icon, shade, puffs, COAT \};/);
  assert.match(things, /kind === 'yarn'/);
});

test('main.js：duo 暴露蓄力与足球调试接口', () => {
  assert.match(main, /lieInWait, letFly, giveUp, pounced, prowling, get aim\(\)/);
  assert.match(main, /get landing\(\) \{ return landing; \}, ask, request,/);
});
