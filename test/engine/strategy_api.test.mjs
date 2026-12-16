import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, scripted, idle, run, runUntil, startBattle, clearArena, setCell, wallCol, tank, place, ofType, observe } from '../helpers.mjs';
import { CONFIG } from '../../src/engine/config.js';
import { PUBLIC_CONFIG, SOUND_RANGE } from '../../src/engine/strategy_api.js';
import { STEEL } from '../../src/engine/map.js';
import { norm } from '../../src/engine/math.js';

const T = CONFIG.tank;
const near = (a, b, eps = 1e-9, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg}期望 ${a} ≈ ${b}（误差 ≤ ${eps}）`);

/** 空竞技场 + 开打，tank 0 摆在 (5.5, 5.5)。返回 { world, events, A, api, self(), warns(), tick() } */
function scene() {
  const { world, events } = makeWorld({ strategies: [scripted('a', () => undefined), idle('b')] });
  clearArena(world);
  startBattle(world);
  const A = place(world, 0, 5.5, 5.5);
  return {
    world, events, A, api: A.api,
    self: () => observe(world, A).self,
    warns: () => ofType(events, 'error').map((e) => e.message),
    tick: () => { world.time += 3.1; },          // 警告每车每 3 秒最多 1 条：推进 time 让下一条能发出来
  };
}
const lastWarn = (s) => { const w = s.warns(); assert.ok(w.length >= 1, '应至少报 1 条警告'); return w[w.length - 1]; };

// ====================================================================== 基础
test('api：对象冻结、身份与常量、log 事件', () => {
  const { world, events, A, api } = scene();
  assert.ok(Object.isFrozen(api));
  assert.equal(api.team, 0);
  assert.equal(api.id, A.id);
  assert.deepEqual(api.arena, { w: world.w, h: world.h });
  assert.equal(api.config, PUBLIC_CONFIG);
  for (const k of ['wallAt', 'hasLineOfSight', 'raycast', 'findPath', 'angleTo', 'angleDiff', 'leadAngle', 'threats', 'dodge', 'zoneAvoid', 'inZone', 'steerTo', 'navigate', 'stopNavigate', 'pickRoamPoint', 'coverFrom', 'defensiveSpot', 'evadePoint', 'roam', 'log']) assert.equal(typeof api[k], 'function', `api.${k}`);
  assert.equal(typeof api.rng.float, 'function');
  api.log('看见敌人');
  api.log('x'.repeat(100));
  api.log(42);
  const logs = ofType(events, 'log');
  assert.deepEqual(logs.map((l) => l.message), ['看见敌人', 'x'.repeat(80), '42'], '超过 80 字截断、非字符串转字符串');
  assert.ok(logs.every((l) => l.team === 0));
});

// ====================================================================== 查询
test('api：wallAt / hasLineOfSight / raycast / findPath', () => {
  const s = scene();
  const { api, world } = s;
  setCell(world, 10, 5, STEEL);
  setCell(world, 6, 7, 1);
  assert.equal(api.wallAt(10.5, 5.5), STEEL);
  assert.equal(api.wallAt(6.5, 7.5), 1);
  assert.equal(api.wallAt(3, 3), 0);
  assert.equal(api.wallAt(0, 0), STEEL);
  assert.equal(api.hasLineOfSight(5.5, 5.5, 15.5, 5.5), false);
  assert.equal(api.hasLineOfSight(5.5, 6.5, 15.5, 6.5), true);
  const r = api.raycast(5.5, 5.5, 0, 10);
  near(r.dist, 4.56, 0.1, '射线步长 0.08');
  assert.deepEqual([r.hit, r.type], ['wall', STEEL]);
  assert.deepEqual(api.raycast(5.5, 5.5, Math.PI, 3), { dist: 3, hit: 'none', type: 0 });
  const p = api.findPath(5.5, 5.5, 12.5, 8.5);
  assert.ok(Array.isArray(p) && p.length >= 3, '绕过 (10,5) 的钢墙');
  assert.deepEqual(p.at(-1), { x: 12.5, y: 8.5 });
  for (let y = 1; y <= 30; y++) setCell(world, 8, y, STEEL);
  assert.equal(api.findPath(5.5, 5.5, 12.5, 5.5), null, '被一整列钢墙隔开 → 不可达');
});

test('api：查询类函数收到非有限数 → 安全默认值 + 一条 error 警告', () => {
  const s = scene();
  const { api } = s;
  s.tick(); assert.equal(api.wallAt(NaN, 1), STEEL, 'wallAt NaN → 按墙处理'); assert.match(lastWarn(s), /api\.wallAt 收到非有限数：x=NaN/);
  s.tick(); assert.equal(api.hasLineOfSight(0, 0, Infinity, 1), false); assert.match(lastWarn(s), /api\.hasLineOfSight 收到非有限数：x1=Infinity/);
  s.tick(); assert.deepEqual(api.raycast(5, 5, NaN, 3), { dist: 0, hit: 'wall', type: STEEL }); assert.match(lastWarn(s), /api\.raycast 收到非有限数：angle=NaN/);
  s.tick(); assert.equal(api.findPath(5, 5, NaN, 3), null); assert.match(lastWarn(s), /api\.findPath 收到非有限数：tx=NaN/);
  assert.equal(s.A.errors, 0, '警告不是抛异常，不计入 errors');
});

// ====================================================================== 数学
test('api：angleTo 两种写法等价（点对象 / x,y）——曾因只接受 x,y 而返回 NaN', () => {
  const s = scene();
  const self = s.self();
  const a = s.api.angleTo(self, 10.5, 8.5), b = s.api.angleTo(self, { x: 10.5, y: 8.5 }), c = s.api.angleTo(self, { x: 10.5, y: 8.5, dist: 5 });
  assert.ok(Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(c), '不能是 NaN');
  near(a, Math.atan2(3, 5), 1e-12);
  assert.equal(a, b);
  assert.equal(a, c);
  near(s.api.angleTo(self, self.x - 5, self.y), Math.PI, 1e-12, '正左方');
  near(s.api.angleTo(self, self.x, self.y + 5), Math.PI / 2, 1e-12, '正下方（y 向下）');
  s.tick();
  assert.ok(Number.isNaN(s.api.angleTo(self, { x: NaN, y: 1 })));
  assert.match(lastWarn(s), /api\.angleTo 收到非有限数：target\.x=NaN/);
});

test('api：angleDiff', () => {
  const s = scene();
  near(s.api.angleDiff(0, 3 * Math.PI / 2), -Math.PI / 2, 1e-12);
  near(s.api.angleDiff(1, 1 + 2 * Math.PI), 0, 1e-12);
  s.tick();
  assert.equal(s.api.angleDiff(NaN, 1), 0);
  assert.match(lastWarn(s), /api\.angleDiff 收到非有限数：from=NaN/);
});

test('api：leadAngle 静止目标 = 当前方位；横向移动目标 = 提前量；非有限数 → NaN', () => {
  const s = scene();
  const self = s.self();
  near(s.api.leadAngle(self.x, self.y, 15.5, 5.5, 0, 0), 0, 1e-12);
  near(s.api.leadAngle(self.x, self.y, 5.5, 15.5, 0, 0), Math.PI / 2, 1e-12);
  // 目标 10 格外以 2 格/s 横向移动：炮弹飞 ~0.72 s，提前量 ≈ 1.44 格 → 约 0.143 rad
  const lead = s.api.leadAngle(self.x, self.y, 15.5, 5.5, 0, 2);
  assert.ok(lead > 0.14 && lead < 0.15, `lead = ${lead}`);
  near(lead, Math.atan2(1.4435, 10), 2e-3, '与迭代收敛值一致');
  // 远离的目标：提前量比当前方位角小
  const away = s.api.leadAngle(self.x, self.y, 10.5, 8.5, 3, -1.8);
  assert.ok(away < Math.atan2(3, 5), '目标沿远离方向移动 → 提前角变小');
  s.tick();
  assert.ok(Number.isNaN(s.api.leadAngle(self.x, self.y, NaN, 5, 0, 0)));
  assert.match(lastWarn(s), /api\.leadAngle 收到非有限数：tx=NaN/);
});

test('api：threats——只算会逼近的炮弹，按到达时间排序，给出垂直逃离角', () => {
  const s = scene();
  const self = s.self();
  const straight = { x: self.x - 3, y: self.y, vx: 14, vy: 0, team: 1 };
  const th = s.api.threats(self, [straight]);
  assert.equal(th.length, 1);
  near(th[0].t, 3 / 14, 1e-9, '到达最近点的时间');
  near(th[0].miss, 0, 1e-9);
  near(th[0].fleeAngle, Math.PI / 2, 1e-12, '炮弹从正左方来、正好在射线上：向下方躲');
  assert.equal(th[0].bullet, straight);
  // 远离而去 / 擦过太远 / 超出时间窗 的都不算威胁
  assert.equal(s.api.threats(self, [{ x: self.x - 3, y: self.y, vx: -14, vy: 0 }]).length, 0, '背向而去');
  assert.equal(s.api.threats(self, [{ x: self.x - 3, y: self.y + 1.0, vx: 14, vy: 0 }]).length, 0, '横向偏离 1.0 > 默认半径 0.85');
  const wide = s.api.threats(self, [{ x: self.x - 3, y: self.y + 1.0, vx: 14, vy: 0 }], 1.2);
  assert.equal(wide.length, 1);
  near(wide[0].miss, 1.0, 1e-9);
  assert.equal(s.api.threats(self, [{ x: self.x - 14, y: self.y, vx: 14, vy: 0 }], 0.85, 0.7).length, 0, '1 秒后才到，超出 0.7 s 的时间窗');
  assert.equal(s.api.threats(self, [{ x: self.x - 14, y: self.y, vx: 14, vy: 0 }], 0.85, 1.5).length, 1, '放宽时间窗就算');
  // 从上方来（self 在弹道右侧）：逃离角取另一侧
  const fromTop = s.api.threats(self, [{ x: self.x, y: self.y - 3, vx: 0, vy: 14 }]);
  near(fromTop[0].fleeAngle, Math.PI, 1e-12, 'cos(π/2)·(self.y−b.y) = 3 > 0 → side = +1 → π/2 + π/2 = π');
  // 排序：先到的在前
  const two = s.api.threats(self, [{ x: self.x - 6, y: self.y, vx: 14, vy: 0 }, { x: self.x - 3, y: self.y, vx: 14, vy: 0 }]);
  assert.ok(two[0].t < two[1].t);
  // 畸形条目跳过
  assert.equal(s.api.threats(self, [null, { x: NaN, y: 0, vx: 1, vy: 0 }, { x: 0, y: 0 }, { x: 1, y: 1, vx: 0, vy: 0 }]).length, 0);
  // 非有限数的参数回落到默认值并警告
  s.tick();
  assert.equal(s.api.threats(self, [straight], NaN).length, 1);
  assert.match(lastWarn(s), /api\.threats 收到非有限数：radius=NaN/);
});

// ====================================================================== 转向 / 躲避
test('api：steerTo——前方空旷满速、正后方原地转、NaN 目标角停车并报告、近距离限速', () => {
  // steerTo 有"候选角承诺"（上一帧的方向只要还空着就继续用），所以每个用例用全新的 api 测原始映射
  const turnFor = (desired, throttle = 1, opts) => { const s = scene(); return s.api.steerTo(s.self(), desired, throttle, opts); };
  let c = turnFor(0);
  assert.equal(c.turn, 0);
  assert.equal(c.throttle, 1);
  near(turnFor(0.4).turn, 1, 1e-9, '0.4 rad / 0.4 = 1');
  near(turnFor(0.2).turn, 0.5, 1e-9, '差 0.2 rad → turn 0.5');
  near(turnFor(-0.2).turn, -0.5, 1e-9);
  c = turnFor(Math.PI);
  assert.ok(c.throttle <= 0, '目标在正后方：原地转，不前进');
  assert.equal(Math.abs(c.turn), 1);
  assert.equal(turnFor(0, 0.5).throttle, 0.5, 'throttle 参数透传');
  near(turnFor(0, 1, { dist: 0.5 }).throttle, 0.15, 1e-9, '离目标 0.5 格：限到下限 0.15');
  near(turnFor(0, 1, { dist: 2.5 }).throttle, 1, 1e-9, '2.5 格外不限速');
  near(turnFor(0, 1, { dist: 1.4 }).throttle, 0.5, 1e-9, '1.4 格：(1.4−0.3)/2.2 = 0.5');
  for (const a of [-3, -1, -0.1, 0, 0.1, 1, 3, Math.PI, -Math.PI]) {
    const r = turnFor(a);
    assert.ok(r.turn >= -1 && r.turn <= 1 && r.throttle >= -1 && r.throttle <= 1, `desired=${a}`);
    assert.equal(Math.sign(r.turn), Math.sign(a) || 0, `转向方向应与目标角一致：${a} → ${r.turn}`);
  }
  const s = scene();
  s.tick();
  assert.deepEqual(s.api.steerTo(s.self(), NaN), { turn: 0, throttle: 0 });
  assert.match(lastWarn(s), /api\.steerTo 收到非有限数：desired=NaN/);
  // 前方是墙：候选角里选最空的方向，不会对着墙满速冲
  const w = scene();
  wallCol(w.world, 3, 8, 7);
  const wallAhead = w.api.steerTo(w.self(), 0);
  assert.ok(Math.abs(wallAhead.turn) > 0.3, `应转向绕开：turn=${wallAhead.turn}`);
  assert.ok(wallAhead.throttle >= 0, '绕开时不会倒车');
  // 同一个 api 连续两帧：目标方向只变了一点、原方向仍空 → 沿用原方向（不打摆）
  const k = scene();
  const kSelf = k.self();
  k.api.steerTo(kSelf, 0);
  assert.equal(k.api.steerTo(kSelf, 0.4).turn, 0, '承诺窗口内继续走原方向');
  assert.notEqual(k.api.steerTo(kSelf, Math.PI / 2).turn, 0, '目标方向变多了就重选');
});

test('api：dodge——有威胁返回转向指令、无威胁返回 null、同一方向 0.6 s 内保持躲闪侧', () => {
  const s = scene();
  const self = s.self();
  const bullet = { x: self.x - 3, y: self.y + 0.05, vx: 14, vy: 0, team: 1 };
  const d1 = s.api.dodge(self, [bullet]);
  assert.equal(typeof d1.turn, 'number');
  assert.equal(d1.throttle, 1);
  near(d1.turn, -1, 1e-9, '炮弹从左侧略偏下来（self 在弹道上方一侧）→ cross<0 → side −1 → fleeAngle = −π/2 → 向上转 turn = −1');
  // 车身稍微挪到弹道另一侧（原来在弹道上方 0.05，现在到下方 0.05）：0.6 s 内仍沿用上一次的躲闪侧（迟滞），不左右翻转
  const shifted = { ...self, y: self.y + 0.1 };
  const d2 = s.api.dodge(shifted, [bullet]);
  assert.equal(Math.sign(d2.turn), Math.sign(d1.turn), '0.6 s 内不翻转');
  // 0.6 s 过后重新判断
  s.world.battleTime = 1;
  const d3 = s.api.dodge(shifted, [bullet]);
  assert.equal(Math.sign(d3.turn), -Math.sign(d1.turn), '0.6 s 后按新的相对位置重新选侧');
  // 无威胁 / 远离的炮弹：返回 null（注意这会把迟滞计时重置，所以放在最后）
  assert.equal(s.api.dodge(self, []), null);
  assert.equal(s.api.dodge(self, [{ x: self.x - 3, y: self.y, vx: -14, vy: 0 }]), null, '远离的炮弹不用躲');
});

// ====================================================================== 导航
test('api：navigate——空地上走向目标并在 0.55 格内到达', () => {
  let last;
  const { world } = makeWorld({ strategies: [scripted('a', (obs, api) => { last = api.navigate(obs.self, 10.5, 5.5); return last; }), idle('b')] });
  clearArena(world);
  startBattle(world);
  const A = place(world, 0, 5.5, 5.5);
  runUntil(world, () => last && last.arrived, 10, '到达');
  assert.equal(last.timedOut, false);
  assert.equal(last.target, null, '到达后目标清空');
  assert.ok(Math.hypot(A.x - 10.5, A.y - 5.5) < 0.55);
  // 到达前每一步都带 target 与 arrived:false
  assert.equal(typeof last.turn, 'number');
});

test('api：navigate——目标被围死 → unreachable；走太久 → timedOut 并带回目标；墙里的目标吸附到最近空格', () => {
  let last;
  const mk = (goal, opts, setup) => {
    const { world } = makeWorld({ strategies: [scripted('a', (obs, api) => { last = api.navigate(obs.self, goal.x, goal.y, opts); return last; }), idle('b')] });
    clearArena(world);
    setup?.(world);
    startBattle(world);
    place(world, 0, 5.5, 5.5);
    return world;
  };
  let world = mk({ x: 15.5, y: 5.5 }, {}, (w) => { for (let y = 4; y <= 6; y++) for (let x = 14; x <= 16; x++) if (x !== 15 || y !== 5) setCell(w, x, y, STEEL); });
  world.step(1 / 60);
  assert.equal(last.arrived, true);
  assert.equal(last.unreachable, true);
  assert.equal(last.timedOut, true);
  assert.deepEqual(last.target, { x: 15.5, y: 5.5 }, '把走不到的目标带回去，让调用方拉黑');
  world = mk({ x: 10.5, y: 5.5 }, { timeout: 0.5 }, (w) => { for (let y = 2; y <= 30; y++) setCell(w, 8, y, STEEL); });   // 只留 y=1 的口子：要绕远路
  last = undefined;
  runUntil(world, () => last && last.arrived, 5, '超时');
  assert.equal(last.timedOut, true);
  assert.equal(last.unreachable, undefined, '有路可走、只是没走到：不算不可达');
  assert.deepEqual(last.target, { x: 10.5, y: 5.5 });
  world = mk({ x: 8.5, y: 5.5 }, {}, (w) => setCell(w, 8, 5, STEEL));
  const A = tank(world, 0);
  last = undefined;
  runUntil(world, () => last && last.arrived, 10, '吸附后到达');
  assert.ok(Math.hypot(A.x - 7.5, A.y - 4.5) < 0.6, `应停在吸附后的空格 (7.5,4.5)：(${A.x.toFixed(2)},${A.y.toFixed(2)})`);
});

test('api：navigate 非有限数 → arrived + 停车 + 警告；stopNavigate 清空目标', () => {
  const s = scene();
  const self = s.self();
  const r = s.api.navigate(self, NaN, 5);
  assert.deepEqual([r.arrived, r.turn, r.throttle, r.target], [true, 0, 0, null]);
  assert.match(lastWarn(s), /api\.navigate 收到非有限数：x=NaN/);
  s.api.navigate(self, 12.5, 5.5);
  assert.equal(typeof s.api.navigate(self, 12.5, 5.5).target, 'object');
  s.api.stopNavigate();
  const after = s.api.navigate(self, 12.5, 5.5);
  assert.equal(after.arrived, false);
});

// ====================================================================== 锁圈
test('api：inZone / zoneSafeR——按下一步收缩后的半径留余量', () => {
  const s = scene();
  const { api, world } = s;
  assert.equal(api.inZone(world.w / 2, world.h / 2), true);
  assert.equal(api.inZone(1.5, 1.5), false, '角落：下一步就会出圈');
  assert.equal(api.inZone(1.5, 1.5, -1), true, '负余量：只看当前圈');
  assert.equal(api.inZone(1.5, 1.5, 1), false, '余量 1：21.16 − 1 < 20.51');
  assert.equal(api.inZone(1.5, 1.5, 0), true, '余量 0：下一步收完后的半径 21.16 仍包含 20.51');
  s.tick();
  assert.equal(api.inZone(NaN, 0), false);
  assert.match(lastWarn(s), /api\.inZone 收到非有限数：x=NaN/);
  world.zoneEnabled = false;
  world.zone = world._zoneAt(0);
  assert.equal(api.inZone(1.5, 1.5), true, '锁圈未启用恒为 true');
});

test('api：zoneAvoid——圈外立刻回圈（进圈）、靠边且快收缩提前挪（靠圈内）、安全时 null', () => {
  const s = scene();
  const { api, world, A } = s;
  const step = () => { world.step(1 / 60); return observe(world, A); };
  // 静止在 (5.5,5.5)：hold 内、离下一步还远 → 安全
  assert.equal(api.zoneAvoid(step().self, null), null);
  // 60 s 时圈已收到 ~19.7，(1.5,1.5) 在圈外（inZone = false）：最优先回圈
  world.battleTime = 60;
  place(world, 0, 1.5, 1.5);
  const outside = step();
  assert.equal(outside.self.inZone, false, '前提：确实在圈外');
  const r = api.zoneAvoid(outside.self, outside);
  assert.ok(r && typeof r.turn === 'number', '应返回移动指令');
  assert.equal(r.label, '进圈');
  const targetR = world.zone.nextR - 3;
  assert.ok(r.target && Math.hypot(r.target.x - world.w / 2, r.target.y - world.h / 2) <= targetR + 1, `目标点应在安全半径 ${targetR.toFixed(1)} 内：${JSON.stringify(r.target)}`);
  // 33 s：下一步 40 s 开始（8 秒内）、车在圈内但靠边 → 提前往圈内挪
  world.battleTime = 33;
  world.zone = world._zoneAt(33);
  const edge = api.zoneAvoid(step().self, null);
  assert.equal(edge && edge.label, '靠圈内');
  // 就在圈心：不用动
  place(world, 0, world.w / 2, world.h / 2);
  world.battleTime = 0;
  assert.equal(api.zoneAvoid(step().self, null), null);
  // 锁圈关闭：永不触发
  place(world, 0, 1.5, 1.5);
  world.battleTime = 60;
  world.zoneEnabled = false;
  assert.equal(api.zoneAvoid(step().self, null), null);
});

// ====================================================================== 选点
test('api：pickRoamPoint——界内空格、距离在 [minD, maxD]、留在圈内安全范围', () => {
  const s = scene();
  const { api } = s;
  for (let i = 0; i < 30; i++) {
    const p = api.pickRoamPoint(s.self());
    assert.ok(p.x > 1 && p.x < 31 && p.y > 1 && p.y < 31);
    assert.equal(api.wallAt(p.x, p.y), 0);
    const d = Math.hypot(p.x - 5.5, p.y - 5.5);
    assert.ok(d >= 5 && d <= 16, `距离 ${d} 应在 [5, 16]`);
    assert.ok(api.inZone(p.x, p.y, 4));
    assert.equal(p.x % 1, 0.5, '格中心');
    assert.equal(p.y % 1, 0.5);
  }
  // 自定义距离范围：有候选就落在范围内；36 次随机采样一个都没有时退回圈心
  for (let i = 0; i < 5; i++) {
    const p = api.pickRoamPoint(s.self(), { minD: 2, maxD: 4 });
    const d = Math.hypot(p.x - 5.5, p.y - 5.5);
    assert.ok((d >= 2 && d <= 4) || (p.x === 16 && p.y === 16), `距离 ${d} 应在 [2, 4] 或退回圈心`);
  }
});

test('api：coverFrom——找到挡在威胁与自己之间的格子；空地上无处可藏返回 null', () => {
  const s = scene();
  const { api, world } = s;
  assert.equal(api.coverFrom(s.self(), 12.5, 5.5, 6), null, '一马平川：所有格子都暴露');
  wallCol(world, 2, 9, 8);
  const cover = api.coverFrom(s.self(), 12.5, 5.5, 6);
  assert.ok(cover, '墙后有掩体');
  assert.ok(cover.x <= 7.5, `掩体应在墙的这一侧：${JSON.stringify(cover)}`);
  assert.equal(api.hasLineOfSight(cover.x, cover.y, 12.5, 5.5), false);
  assert.equal(api.wallAt(cover.x, cover.y), 0);
  assert.equal(cover.x % 1, 0.5);
});

test('api：defensiveSpot / evadePoint', () => {
  const s = scene();
  const { api, world } = s;
  const spot = api.defensiveSpot(s.self());
  assert.ok(spot && typeof spot.x === 'number' && typeof spot.score === 'number' && typeof spot.d === 'number');
  assert.equal(api.wallAt(spot.x, spot.y), 0);
  assert.equal(api.inZone(spot.x, spot.y, 3.5), true, '阵地要在下一步圈里靠内');
  assert.equal(spot.x % 1, 0.5, '格中心');
  assert.equal(spot.y % 1, 0.5);
  assert.ok(spot.d <= 7 * Math.SQRT2 + 1e-9, `在 maxR 内：d=${spot.d}`);
  assert.ok(Math.hypot(spot.x - world.w / 2, spot.y - world.h / 2) < Math.hypot(5.5 - world.w / 2, 5.5 - world.h / 2) - 1, '锁圈启用时优先选靠圈心的阵地');
  const other = api.defensiveSpot(s.self(), 7, new Set([`${spot.x - 0.5},${spot.y - 0.5}`]));
  assert.ok(!(other.x === spot.x && other.y === spot.y), 'exclude 里的格子不再选');
  // 被钢墙围死：没有可用阵地
  for (let y = 4; y <= 6; y++) for (let x = 4; x <= 6; x++) if (x !== 5 || y !== 5) setCell(world, x, y, STEEL);
  assert.equal(api.defensiveSpot(s.self(), 1), null, '周围没有可用的阵地');
  // evadePoint
  place(world, 0, world.w / 2, world.h / 2);
  const self = s.self();
  for (let i = 0; i < 20; i++) {
    const p = api.evadePoint(self, 0, 6);
    assert.equal(api.wallAt(p.x, p.y), 0);
    const d = Math.hypot(p.x - self.x, p.y - self.y);
    assert.ok(d >= 4.2 - 1e-9 && d <= 7.2 + 1e-9, `逃离点距离 ${d} 应在 [0.7d, 1.2d]`);
    const a = Math.atan2(p.y - self.y, p.x - self.x);
    assert.ok(Math.abs(norm(a)) <= 0.7 + 1e-9, '方向在 awayAngle ± 0.7 内');
  }
});

// ====================================================================== 综合
test('api：roam——无目标搜索、看见敌人追击、听见枪声循声；返回 navigate 风格指令', () => {
  const s = scene();
  const { api, world, A } = s;
  const obs = () => observe(world, A);
  let r = api.roam(s.self(), obs());
  assert.equal(typeof r.turn, 'number');
  assert.equal(typeof r.throttle, 'number');
  assert.equal(typeof r.arrived, 'boolean');
  assert.equal(r.label, '搜索');
  assert.ok(r.target, '搜索时有目标点');
  const scaled = api.roam(s.self(), obs(), { throttle: 0.5 });
  assert.ok(Math.abs(scaled.throttle) <= 0.5 + 1e-9, 'opts.throttle 限制油门');
  // 看见敌人
  place(world, 1, 10.5, 5.5);
  r = api.roam(s.self(), obs());
  assert.equal(r.label, '追击');
  // 听见枪声（没有目击）
  const s2 = scene();
  s2.world.sounds.push({ x: 12.5, y: 4.5, t: 0, team: 1 });
  r = s2.api.roam(s2.self(), observe(s2.world, s2.A));
  assert.equal(r.label, '循声搜索');
  assert.ok(r.target && Math.hypot(r.target.x - 12.5, r.target.y - 4.5) < 1.5, '目标 ≈ 声源');
  // 不听声：只搜索
  r = s2.api.roam(s2.self(), observe(s2.world, s2.A), { listen: false });
  assert.equal(r.label, '搜索');
  // 圈外时 roam 优先回圈
  s2.world.battleTime = 60;
  place(s2.world, 0, 1.5, 1.5);
  const outsideSelf = { ...observe(s2.world, s2.A).self, inZone: false };
  r = s2.api.roam(outsideSelf, observe(s2.world, s2.A));
  assert.equal(r.label, '进圈');
});

test('api：rng——同种子可复现、区间写反 / 非有限数 / 空数组都有警告与安全返回值', () => {
  const a = scene().api.rng, b = scene().api.rng;
  assert.deepEqual([a.float(), a.int(1, 6), a.sign(), a.pick(['x', 'y'])], [b.float(), b.int(1, 6), b.sign(), b.pick(['x', 'y'])], '同种子同序列');
  const s = scene();
  const rng = s.api.rng;
  for (let i = 0; i < 200; i++) { const n = rng.int(2, 4); assert.ok(n >= 2 && n <= 4 && Number.isInteger(n)); }
  assert.equal(rng.float(3, 3), 3);
  s.tick(); assert.equal(rng.float(5, 1), 5, '区间写反：返回 a'); assert.match(lastWarn(s), /api\.rng\.float\(a, b\) 需满足 a ≤ b，收到 a=5, b=1/);
  s.tick(); assert.equal(rng.int(5, 1), 5); assert.match(lastWarn(s), /api\.rng\.int\(a, b\)/);
  s.tick(); assert.equal(rng.float(NaN, 1), 0); assert.match(lastWarn(s), /api\.rng\.float 收到非有限数：a=NaN/);
  s.tick(); assert.equal(rng.int(0, Infinity), 0); assert.match(lastWarn(s), /api\.rng\.int 收到非有限数：b=Infinity/);
  s.tick(); assert.equal(rng.pick([]), undefined); assert.match(lastWarn(s), /api\.rng\.pick\(arr\) 需要非空数组，收到 空数组/);
  s.tick(); assert.equal(rng.pick('abc'), undefined); assert.match(lastWarn(s), /收到 string/);
  s.tick(); assert.equal(rng.chance(NaN), false); assert.match(lastWarn(s), /api\.rng\.chance\(p\) 需要 0~1 的数，收到 NaN/);
  assert.equal(typeof rng.chance(0.5), 'boolean');
  assert.ok([-1, 1].includes(rng.sign()));
});

test('api：每辆坦克的 api 互相隔离（记忆、rng 不共享）', () => {
  const { world } = makeWorld({ strategies: [scripted('a', () => undefined), scripted('b', () => undefined)] });
  clearArena(world);
  startBattle(world);
  const [A, B] = world.tanks;
  assert.notEqual(A.api, B.api);
  assert.notEqual(A.api.rng, B.api.rng);
  assert.notEqual(A.api.rng.float(), A.api.rng.float(), '同一个 rng 连续取值不同');
  assert.notEqual(A.api.rng.float(), B.api.rng.float(), '不同队的 rng 序列不同（种子含队伍号）');
  assert.notEqual(A.api.arena, B.api.arena);
});
