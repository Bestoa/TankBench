import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, scripted, idle, run, runUntil, startBattle, clearArena, setCell, wallCol, cellAt, tank, place, center, ofType, lastOf, quiet, SEC } from '../helpers.mjs';
import { CONFIG, STEP } from '../../src/engine/config.js';
import { EMPTY, BRICK, STEEL } from '../../src/engine/map.js';

const T = CONFIG.tank, B = CONFIG.bullet, Z = CONFIG.zone;
const near = (a, b, eps = 1e-6, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg}期望 ${a} ≈ ${b}（误差 ≤ ${eps}）`);

/** 空竞技场（只剩外框）+ 跳过倒计时，返回 { world, events } */
function arena(strategies, { teams = strategies.length, seed = 'arena' } = {}) {
  const r = makeWorld({ teams, strategies, seed });
  clearArena(r.world);
  startBattle(r.world);
  return r;
}
/** 一辆坦克在 empty 竞技场里按固定指令跑 n 步，返回 { world, events, t } */
function drive(cmd, steps, { x = 5.5, y = 5.5, heading = 0, turret = heading, hp, setup, teams = 2, team = 0 } = {}) {
  const strategies = Array.from({ length: teams }, (_, i) => (i === team ? scripted(`s${i}`, () => (typeof cmd === 'function' ? cmd() : cmd)) : idle(`i${i}`)));
  const { world, events } = arena(strategies, { teams });
  const t = place(world, team, x, y, { heading, turret, hp });
  if (setup) setup(world);
  run(world, steps);
  return { world, events, t };
}

// ====================================================================== 构造 / 倒计时
test('world：构造——队伍、坦克初始状态、地图种子、锁圈初始值', () => {
  const { world } = makeWorld({ teams: 2, seed: 'seed-a', round: 3 });
  assert.equal(world.tanks.length, 2);
  assert.equal(world.teams.length, 2);
  assert.equal(world.state, 'countdown');
  assert.equal(world.countdown, CONFIG.round.countdown);
  assert.equal(world.battleTime, 0);
  assert.equal(world.w, 32);
  assert.equal(world.h, 32);
  assert.equal(world.mapSeed, 'seed-a#3');
  assert.equal(makeWorld({ seed: 'a', round: 1, variant: 2 }).world.mapSeed, 'a#1v2', '换图后的种子带 variant');
  const cx = (world.w - 1) / 2, cy = (world.h - 1) / 2;
  world.tanks.forEach((t, i) => {
    assert.equal(t.team, i);
    assert.equal(t.id, i + 1, '坦克 id 从 1 起');
    assert.equal(t.hp, T.maxHp);
    assert.equal(t.alive, true);
    assert.equal(t.speed, 0);
    assert.equal(t.cooldown, 0);
    assert.equal(t.errors, 0);
    assert.equal(t.kills + t.deaths + t.shots + t.hits, 0);
    assert.equal(t.heading, Math.atan2(cy - t.y, cx - t.x), '出生时车头朝向场地中心');
    assert.equal(t.turret, t.heading);
    assert.equal(typeof t.api.steerTo, 'function');
    assert.equal(typeof t.brain.decide, 'function');
    assert.equal(t.strategy.id, `idle-${i}`);
    assert.ok(t.x > 0 && t.x < world.w && t.y > 0 && t.y < world.h);
  });
  assert.deepEqual(world.teams.map((x) => x.name), CONFIG.teams.slice(0, 2));
  assert.equal(world.teams[0].strategy.name, 'idle-0');
  assert.equal(world.teams[1].color, CONFIG.colors[1]);
  // 锁圈：hold 内保持全场外接圆
  assert.equal(world.zoneEnabled, true);
  const z = world.zone;
  assert.equal(z.x, 16);
  assert.equal(z.y, 16);
  near(z.r, Math.hypot(32, 32) / 2, 1e-9, 'r0');
  assert.equal(z.nextT, Z.hold);
  assert.ok(z.nextR < z.r && z.nextR > z.minR);
  assert.equal(z.ramping, false);
  assert.equal(z.active, true);
  for (const k of ['hold', 'stepEvery', 'ramp', 'steps', 'minR', 'dps']) assert.equal(z[k], Z[k]);
});

test('world：倒计时期间不推进战斗时间、不调用策略；到点发出 battleStart', () => {
  let calls = 0;
  const { world, events } = makeWorld({ strategies: [scripted('a', () => { calls++; }), idle('b')] });
  const n = Math.round(CONFIG.round.countdown * SEC);
  run(world, n - 1);
  assert.equal(world.state, 'countdown');
  assert.equal(world.battleTime, 0);
  assert.equal(calls, 0);
  assert.equal(ofType(events, 'battleStart').length, 0);
  world.step(STEP);
  assert.equal(world.state, 'running');
  assert.equal(ofType(events, 'battleStart').length, 1);
  assert.equal(events.find((e) => e.type === 'battleStart').t, 0);
  assert.equal(world.battleTime, 0, '翻转状态的那一步直接返回，不推进战斗时间');
  assert.equal(calls, 0, '那一步也不决策');
  world.step(STEP);
  near(world.battleTime, STEP, 1e-12);
  assert.equal(calls, 1);
});

test('world：所有事件都带 t = 战斗时间', () => {
  const { world, events } = arena([scripted('a', () => ({ throttle: 1, fire: true, aim: 0 })), idle('b')]);
  place(world, 0, 5.5, 5.5);
  run(world, 30);
  assert.ok(events.length >= 2, `应有 battleStart 与 fire 事件：${events.map((e) => e.type)}`);
  for (const e of events) if (e.type !== 'battleStart') assert.equal(typeof e.t, 'number', `${e.type} 事件缺 t`);
  assert.ok(events.every((e) => e.t === undefined || e.t >= 0));
});

// ====================================================================== 运动学
test('world：油门 1 时按加速度起步，0.34 s 后到满速 3.4 格/s', () => {
  const { world, t } = drive({ throttle: 1 }, 1);
  near(t.speed, T.accel * STEP, 1e-9);
  near(t.x, 5.5 + T.accel * STEP * STEP, 1e-9);
  run(world, 19);
  near(t.speed, 20 * T.accel * STEP, 1e-9, '第 20 步还没到满速');
  run(world, 1);
  assert.equal(t.speed, T.maxSpeed, '第 21 步恰好到达满速');
  near(t.vx, T.maxSpeed, 1e-9);
  near(t.vy, 0, 1e-9);
  run(world, SEC);
  // 位移：前 21 步加速段 Σ(k/6)/60 (k=1..20) + 3.4/60 = 0.64，之后 60 步满速 3.4
  near(t.x, 5.5 + 0.64 + T.maxSpeed, 0.01, '位移');
});

test('world：转向速率 2.8 rad/s、倒车最高 2.2 格/s、油门与转向被钳在 [-1, 1]', () => {
  const r1 = drive({ throttle: 0, turn: 1 }, SEC);
  near(r1.t.heading, T.turnRate, 1e-9);
  near(r1.t.x, 5.5, 1e-9, '不前进');
  near(drive({ throttle: 0, turn: -1 }, SEC).t.heading, -T.turnRate, 1e-9);
  near(drive({ throttle: 0, turn: 0.5 }, SEC).t.heading, T.turnRate / 2, 1e-9);
  near(drive({ throttle: 0, turn: 7 }, SEC).t.heading, T.turnRate, 1e-9, 'turn 超界被钳到 1');
  const rev = drive({ throttle: -1 }, SEC + 21);
  assert.equal(rev.t.speed, -T.reverseSpeed);
  assert.ok(rev.t.x < 5.5, '倒车向后');
  assert.equal(drive({ throttle: 9 }, SEC).t.speed, T.maxSpeed, 'throttle 超界被钳到 1');
});

test('world：松开油门后按加速度减速到 0；炮塔按 3.8 rad/s 转向 aim，aim 为 null 时不动', () => {
  const { world, t } = drive({ throttle: 1 }, SEC);
  assert.equal(t.speed, T.maxSpeed);
  t.brain = { decide: () => ({ throttle: 0 }) };     // 之后松油门
  run(world, 20);
  near(t.speed, T.maxSpeed - 20 * T.accel * STEP, 1e-9, '每步减速 10/60');
  run(world, 1);
  assert.equal(t.speed, 0, '0.34 s 后停下');
  run(world, SEC);
  assert.equal(t.speed, 0, '不会反向');
  // 炮塔
  const a = drive({ throttle: 0, aim: 2.0 }, 1);
  near(a.t.turret, T.turretRate * STEP, 1e-9, '一步最多转 3.8/60');
  const b = drive({ throttle: 0, aim: 2.0 }, 32);
  near(b.t.turret, 2.0, 1e-9, '2.0 rad 需要 32 步到达');
  const c = drive({ throttle: 0, aim: -2.0 }, SEC);
  near(c.t.turret, -2.0, 1e-9);
  // 最远的目标就是正后方 π（3.14 rad）：50 步到达，所以用 30 步验证"每步最多 rate·dt"
  const d = drive({ throttle: 0, aim: Math.PI }, 30);
  near(d.t.turret, 30 * T.turretRate * STEP, 1e-9, '30 步转了 30 × rate·dt，不会瞬移');
  const g = drive({ throttle: 0, aim: Math.PI }, SEC);
  near(g.t.turret, Math.PI, 1e-9, '50 步到达正后方后停住');
  const e = drive({ throttle: 0, aim: null }, SEC);
  near(e.t.turret, 0, 1e-12, 'aim 为 null 炮塔不动');
  const f = drive({ throttle: 0 }, SEC);
  near(f.t.turret, 0, 1e-12, '缺省 aim 炮塔不动');
});

// ====================================================================== 碰撞
test('world：撞钢墙停下（车体半宽 0.4）、blocked = 1；砖墙同样阻挡', () => {
  const { world, t } = drive({ throttle: 1 }, 120, { setup: (w) => setCell(w, 8, 5, STEEL) });
  near(t.x, 8 - T.radius - 1e-4, 1e-3);
  assert.equal(t.y, 5.5);
  assert.equal(t.blocked, 1, '顶着墙：一点没动');
  assert.equal(cellAt(world, 8, 5), STEEL, '钢墙不会被撞坏');
  const b = drive({ throttle: 1 }, 120, { setup: (w) => setCell(w, 8, 5, BRICK) });
  near(b.t.x, 8 - T.radius - 1e-4, 1e-3);
  assert.equal(cellAt(b.world, 8, 5), BRICK, '坦克不能撞碎砖墙，只能绕或打');
});

test('world：倒车撞墙、斜着撞墙只停一个轴', () => {
  const back = drive({ throttle: -1 }, 120, { setup: (w) => setCell(w, 3, 5, STEEL) });
  near(back.t.x, 4 + T.radius + 1e-4, 1e-3);
  const diag = drive({ throttle: 1 }, 200, { heading: Math.PI / 4, setup: (w) => wallCol(w, 1, 30, 8) });
  near(diag.t.x, 8 - T.radius - 1e-4, 1e-3, 'x 被墙挡住');
  assert.ok(diag.t.y > 5.5 + 1, 'y 继续滑动');
  assert.ok(diag.t.blocked > 0 && diag.t.blocked < 1, `只停一个轴：blocked 应介于 0 和 1 之间（${diag.t.blocked}）`);
});

test('world：两车重叠时互相推开到最小间距 0.8，且不推进墙里', () => {
  const { world } = arena([idle('a'), idle('b')]);
  place(world, 0, 10, 10);
  place(world, 1, 10.5, 10);
  world.step(STEP);
  const d = Math.hypot(tank(world, 0).x - tank(world, 1).x, tank(world, 0).y - tank(world, 1).y);
  near(d, T.radius * 2, 1e-6);
  near(tank(world, 0).x, 9.85, 1e-6, '各让一半');
  near(tank(world, 1).x, 10.65, 1e-6);
  // 贴着左边框的两辆车：推开后再被解出墙体
  place(world, 0, 1.45, 5.5);
  place(world, 1, 1.85, 5.5);
  world.step(STEP);
  for (const t of world.tanks) assert.ok(t.x - T.radius >= 1 - 1e-6, `车 ${t.team} 不应嵌进外框：x=${t.x}`);
  const d2 = Math.hypot(tank(world, 0).x - tank(world, 1).x, tank(world, 0).y - tank(world, 1).y);
  assert.ok(d2 > 0.55, `被墙挤住时仍应尽量分开：d=${d2}`);
});

// ====================================================================== 开火 / 炮弹
test('world：开火——炮弹从炮口（0.72 格）射出、速度 14、冷却 0.8 s、记枪声与 fire 事件', () => {
  const { world, events, t } = drive({ throttle: 0, fire: true, aim: 0 }, 1, { x: 10.5, y: 10.5 });
  assert.equal(world.bullets.length, 1);
  const b = world.bullets[0];
  const muzzle = 10.5 + 0.72;
  near(b.x, muzzle + B.speed * STEP, 1e-9, '发射的那一步结束时已经前进了一步');
  near(b.y, 10.5, 1e-9);
  near(b.vx, B.speed, 1e-9);
  near(b.vy, 0, 1e-9);
  assert.equal(b.team, 0);
  assert.equal(b.owner, t.id);
  assert.equal(b.id, 1, '炮弹 id 从 1 起');
  near(b.life, B.life - STEP, 1e-9);
  assert.equal(t.shots, 1);
  assert.equal(t.cooldown, T.fireCooldown, '冷却先倒计时再开火：开火那一步结束后冷却正好是 0.8');
  assert.equal(world.sounds.length, 1);
  near(world.sounds[0].x, muzzle, 1e-9, '枪声位置 = 炮口');
  assert.equal(world.sounds[0].team, 0);
  const ev = lastOf(events, 'fire');
  assert.deepEqual([ev.type, ev.team, ev.owner, ev.bid, ev.angle], ['fire', 0, t.id, 1, 0]);
  near(ev.x, muzzle, 1e-9);
  world.step(STEP);
  near(world.bullets[0].x, muzzle + 2 * B.speed * STEP, 1e-9, '每步前进 speed·dt');
  assert.equal(world.bullets.length, 1, '冷却中不开火');
});

test('world：冷却 0.8 s → 3.33 秒内正好 5 发，间隔 48 步', () => {
  const { events } = drive({ throttle: 0, fire: true, aim: 0 }, 200);
  const fires = ofType(events, 'fire');
  assert.equal(fires.length, 5);
  const steps = fires.map((e) => e.t * SEC);
  for (let i = 1; i < steps.length; i++) assert.ok(Math.abs(steps[i] - steps[i - 1] - 48) <= 1, `第 ${i + 1} 发间隔 ${steps[i] - steps[i - 1]} 步`);
});

test('world：炮弹打钢墙冒火花（不破坏）、打砖墙两发碎、打坦克扣 22 血', () => {
  const steel = drive({ throttle: 0, fire: true, aim: 0 }, 14, { x: 10.5, y: 10.5, setup: (w) => setCell(w, 14, 10, STEEL) });
  const wh = lastOf(steel.events, 'wallHit');
  assert.ok(wh, '应有 wallHit');
  assert.deepEqual([wh.cx, wh.cy, wh.cell, wh.broke, wh.team], [14, 10, STEEL, false, 0]);
  assert.equal(cellAt(steel.world, 14, 10), STEEL);
  assert.equal(steel.world.bullets.length, 0, '炮弹消失');
  assert.equal(steel.t.wallHits, 1);
  const brick = drive({ throttle: 0, fire: true, aim: 0 }, 70, { x: 10.5, y: 10.5, setup: (w) => setCell(w, 14, 10, BRICK) });
  const hits = ofType(brick.events, 'wallHit');
  assert.equal(hits.length, 2, '两发都打在同一块砖上');
  assert.deepEqual(hits.map((h) => h.broke), [false, true]);
  assert.equal(ofType(brick.events, 'wallBreak').length, 1);
  assert.deepEqual([ofType(brick.events, 'wallBreak')[0].x, ofType(brick.events, 'wallBreak')[0].y], [14, 10]);
  assert.equal(cellAt(brick.world, 14, 10), EMPTY, '第二发后砖碎');
  assert.equal(brick.world.brickHp[10 * brick.world.w + 14], 0);
  // 打坦克
  const hit = drive({ throttle: 0, fire: true, aim: 0 }, 10, { x: 10.5, y: 10.5, setup: (w) => place(w, 1, 13.5, 10.5) });
  const h = lastOf(hit.events, 'hit');
  assert.ok(h, '应命中');
  assert.deepEqual([h.team, h.id, h.byTeam, h.byId, h.damage, h.hp], [1, tank(hit.world, 1).id, 0, hit.t.id, T.damage, T.maxHp - T.damage]);
  assert.equal(tank(hit.world, 1).hp, 78);
  assert.equal(hit.t.hits, 1, '射手命中数 +1');
  assert.equal(hit.t.kills, 0);
  const lh = tank(hit.world, 1).lastHit;
  assert.deepEqual([lh.byTeam, lh.angle], [0, 0]);
  near(lh.time, h.t, 1e-9);
  assert.ok(tank(hit.world, 1).flash > 0);
});

test('world：炮弹飞行 1.6 s 后消失；贴墙开火照样发射（下一步撞墙）', () => {
  // 炮弹在发射的那一步就前进一步并扣一点寿命：96 步 ≈ 1.6 s。浮点残差可能让它在第 95 或 96 步消失，所以只卡 90 / 100 两端
  const far = drive({ throttle: 0, fire: true, aim: 0 }, 1, { x: 2.5, y: 2.5 });
  far.t.brain = { decide: () => ({}) };          // 只打这一发
  run(far.world, 89);
  assert.equal(far.world.bullets.length, 1, '1.5 s 时还在飞');
  run(far.world, 10);
  assert.equal(far.world.bullets.length, 0, '1.67 s 后消失');
  assert.ok(far.world.bullets.length === 0);
  const pb = drive({ throttle: 0, fire: true, aim: 0 }, 1, { x: 5.5, y: 5.5, setup: (w) => setCell(w, 6, 5, STEEL) });
  assert.equal(ofType(pb.events, 'fire').length, 1, '炮口在墙里也发射（以前会被静默吞掉）');
  assert.equal(ofType(pb.events, 'wallHit').length, 1, '炮弹前进第一步就撞上这堵墙');
  assert.equal(pb.world.bullets.length, 0);
  assert.equal(pb.t.wallHits, 1);
});

test('world：5 发击毁——kill 事件、击杀/阵亡计数、回合以 elimination 结束', () => {
  const { world, events, t } = drive({ throttle: 0, fire: true, aim: 0 }, 1, { x: 10.5, y: 10.5, setup: (w) => place(w, 1, 13.5, 10.5, { hp: T.damage }) });
  runUntil(world, (w) => w.state === 'over', 5, '击毁');
  const k = lastOf(events, 'kill');
  assert.deepEqual([k.cause, k.killerTeam, k.victimTeam, k.killerName, k.victimName, k.killerStrategy, k.victimStrategy], ['tank', 0, 1, CONFIG.teams[0], CONFIG.teams[1], 's0', 'i1']);
  near(k.x, 13.5, 1e-9);
  const v = tank(world, 1);
  assert.equal(v.alive, false);
  assert.equal(v.hp, 0);
  assert.equal(v.deaths, 1);
  assert.equal(t.kills, 1);
  assert.equal(ofType(events, 'hit').length, 1);
  const re = lastOf(events, 'roundEnd');
  assert.deepEqual([re.type, re.winner, re.reason], ['roundEnd', 0, 'elimination']);
  assert.equal(world.winner, 0);
  assert.equal(world.reason, 'elimination');
  assert.equal(world.state, 'over');
});

test('world：同一步互相击毁 → 平局；回合结束后不再决策、不再推进', () => {
  let calls = 0;
  const { world, events } = arena([
    scripted('a', () => { calls++; return { throttle: 0, fire: true, aim: 0 }; }, { name: '甲' }),
    scripted('b', () => ({ throttle: 0, fire: true, aim: Math.PI }), { name: '乙' }),
  ]);
  place(world, 0, 10.5, 10.5, { hp: T.damage, heading: 0, turret: 0 });
  place(world, 1, 12.5, 10.5, { hp: T.damage, heading: Math.PI, turret: Math.PI });   // 炮塔一开始就对着对方（否则第一发会沿初始朝向打出去）
  const steps = runUntil(world, (w) => w.state === 'over', 5, '同归于尽');
  assert.equal(ofType(events, 'kill').length, 2, '两辆同时被击毁');
  assert.equal(ofType(events, 'hit').length, 2);
  assert.ok(world.tanks.every((t) => !t.alive));
  const re = lastOf(events, 'roundEnd');
  assert.equal(re.winner, null);
  assert.equal(re.reason, 'elimination');
  const c = calls, bt = world.battleTime;
  run(world, 30);
  assert.equal(calls, c, '结束后不再调用 decide');
  assert.equal(world.battleTime, bt, '结束后战斗时间冻结');
  assert.equal(ofType(events, 'roundEnd').length, 1, '只结束一次');
  assert.ok(steps < 60);
});

// ====================================================================== 超时判定
test('world：超时按 剩余血量比 × 参与度（0 次命中 ×0.6 / 1 次 ×0.8 / ≥2 次 ×1）判胜', () => {
  const { world, events } = arena([idle('a'), idle('b')]);
  world.zoneEnabled = false;
  place(world, 0, 10.5, 10.5);
  place(world, 1, 20.5, 20.5);
  tank(world, 0).hits = 2;
  world.battleTime = CONFIG.round.timeLimit - STEP / 2;
  world.step(STEP);
  const re = lastOf(events, 'roundEnd');
  assert.equal(re.reason, 'timeout');
  assert.equal(re.winner, 0);
  assert.deepEqual(re.judged, [1, 0.6]);
  assert.deepEqual(re.hits, [2, 0]);
  assert.equal(world.state, 'over');
});

test('world：超时判定的各种组合', () => {
  const judge = ({ hpA = 100, hpB = 100, hitsA = 0, hitsB = 0 }) => {
    const { world, events } = arena([idle('a'), idle('b')]);
    world.zoneEnabled = false;
    place(world, 0, 10.5, 10.5, { hp: hpA });
    place(world, 1, 20.5, 20.5, { hp: hpB });
    tank(world, 0).hits = hitsA;
    tank(world, 1).hits = hitsB;
    world.battleTime = CONFIG.round.timeLimit - STEP / 2;
    world.step(STEP);
    const re = lastOf(events, 'roundEnd');
    return { winner: re.winner, judged: re.judged };
  };
  assert.deepEqual(judge({ hitsA: 1 }), { winner: 0, judged: [0.8, 0.6] }, '1 次命中 ×0.8');
  assert.deepEqual(judge({}), { winner: null, judged: [0.6, 0.6] }, '双方都不开火：平局');
  assert.deepEqual(judge({ hpA: 50, hitsA: 2 }), { winner: 1, judged: [0.5, 0.6] }, '血量一半但满参与度，输给满血不出手的一方');
  assert.deepEqual(judge({ hpA: 60, hitsA: 2, hpB: 100, hitsB: 1 }), { winner: 1, judged: [0.6, 0.8] });
  assert.deepEqual(judge({ hpA: 100, hitsA: 2, hpB: 80, hitsB: 2 }), { winner: 0, judged: [1, 0.8] });
  assert.deepEqual(judge({ hpA: 100, hitsA: 5, hpB: 100, hitsB: 3 }), { winner: null, judged: [1, 1] }, '命中超过 2 次系数封顶');
  assert.deepEqual(judge({ hpA: 33, hitsA: 2 }), { winner: 1, judged: [0.33, 0.6] }, 'judged 保留 3 位小数');
});

// ====================================================================== 锁圈
test('world：锁圈时间线——40 s 保持、每 10 s 收一步、3 s 收完、12 步到半径 5', () => {
  const { world } = makeWorld();
  const r0 = Math.hypot(world.w, world.h) / 2, step = (r0 - Z.minR) / Z.steps;
  let z = world._zoneAt(0);
  near(z.r, r0, 1e-9);
  assert.equal(z.nextT, 40);
  near(z.nextR, r0 - step, 1e-9);
  assert.equal(z.ramping, false);
  z = world._zoneAt(39.999);
  near(z.r, r0, 1e-9);
  z = world._zoneAt(40);
  assert.equal(z.ramping, true, '40 s 开始收第一步');
  near(z.r, r0, 1e-9);
  assert.equal(z.nextT, 40);
  z = world._zoneAt(41.5);
  near(z.r, r0 - step * 0.5, 1e-9, '3 s 内线性收完');
  assert.equal(z.ramping, true);
  z = world._zoneAt(43);
  near(z.r, r0 - step, 1e-9);
  assert.equal(z.ramping, false);
  assert.equal(z.nextT, 50, '下一步 50 s 开始');
  near(z.nextR, r0 - 2 * step, 1e-9);
  z = world._zoneAt(50);
  assert.equal(z.ramping, true);
  z = world._zoneAt(150);
  near(z.r, r0 - 11 * step, 1e-9, '第 11 步刚要开始');
  assert.equal(z.nextT, 150);
  z = world._zoneAt(153);
  near(z.r, Z.minR, 1e-9, '最后一步收完');
  assert.equal(z.nextT, null, '没有下一步');
  assert.equal(z.nextR, Z.minR);
  z = world._zoneAt(170);
  near(z.r, Z.minR, 1e-9);
  assert.equal(z.ramping, false);
  for (let t = 0; t <= 180; t += 0.05) { const q = world._zoneAt(t); assert.ok(q.r <= r0 + 1e-9 && q.r >= Z.minR - 1e-9, `t=${t} r=${q.r}`); }
});

test('world：圈外每秒掉 6 血、obs.self.inZone = false；圈心不掉血', () => {
  const { world } = arena([idle('a'), idle('b')]);
  const A = place(world, 0, 1.5, 1.5), Bc = place(world, 1, 16, 16);
  world.battleTime = 60;                       // 此时半径已收到 ~19.7，(1.5,1.5) 在圈外
  run(world, SEC);
  near(A.hp, T.maxHp - Z.dps, 0.02, '1 秒掉 6 血');
  assert.equal(Bc.hp, T.maxHp);
  assert.equal(A.inZone, false);
  assert.equal(Bc.inZone, true);
  assert.equal(A.obs.self.inZone, false);
  assert.ok(A.obs.zone.r < world.zone.r0 && A.obs.zone.r > Z.minR, `obs.zone.r = ${A.obs.zone.r} 应在收缩中`);
  assert.equal(A.obs.zone.active, true);
  run(world, SEC);
  near(A.hp, T.maxHp - 2 * Z.dps, 0.02);
});

test('world：圈外耗血致死算锁圈淘汰，不记功于任何队伍', () => {
  const { world, events } = arena([idle('a'), idle('b')]);
  const A = place(world, 0, 1.5, 1.5, { hp: 3 });
  place(world, 1, 16, 16);
  world.battleTime = 60;
  runUntil(world, (w) => w.state === 'over', 5, '锁圈淘汰');
  const k = lastOf(events, 'kill');
  assert.deepEqual([k.cause, k.killerTeam, k.killerName, k.killerStrategy, k.victimTeam], ['zone', null, null, null, 0]);
  assert.equal(A.alive, false);
  assert.equal(A.deaths, 1);
  assert.equal(tank(world, 1).kills, 0);
  assert.equal(lastOf(events, 'roundEnd').winner, 1);
  assert.equal(lastOf(events, 'roundEnd').reason, 'elimination');
});

test('world：关闭锁圈后圈外不掉血、obs.zone.active = false', () => {
  const { world } = arena([idle('a'), idle('b')]);
  world.zoneEnabled = false;
  const A = place(world, 0, 1.5, 1.5);
  world.battleTime = 100;
  run(world, SEC * 2);
  assert.equal(A.hp, T.maxHp);
  assert.equal(world.zone.active, false);
  assert.equal(A.obs.zone.active, false);
  assert.equal(A.obs.self.inZone, true);
});

test('world：枪声 2.5 秒后过期', () => {
  const { world } = drive({ throttle: 0, fire: true, aim: 0 }, 1);
  world.tanks[0].brain = { decide: () => ({}) };        // 只响这一枪，便于跟踪它
  const t0 = world.sounds[0].t;
  assert.equal(world.sounds.length, 1);
  run(world, SEC * 2);
  assert.equal(world.sounds.length, 1, '2 s 时还在');
  run(world, 27);                                       // battleTime ≈ 2.48：2.48 − t0 < 2.5
  assert.equal(world.sounds.length, 1, '2.48 s 时还在');
  run(world, 6);                                        // battleTime ≈ 2.58
  assert.equal(world.sounds.length, 0, '超过 2.5 s 被清掉');
});

// ====================================================================== 策略错误
test('world：decide 抛异常 → error 事件（含堆栈）、坦克停车、每 3 秒最多报一条、60 次后不再调用', async () => {
  let calls = 0;
  const boom = scripted('boom', () => { calls++; throw new Error('boom'); });
  const { world, events } = arena([boom, idle('b')]);
  const A = place(world, 0, 5.5, 5.5);
  await quiet(() => run(world, 1));
  const e = ofType(events, 'error')[0];
  assert.equal(e.message, 'boom');
  assert.match(e.stack, /boom/);
  assert.equal(e.team, 0);
  assert.equal(e.strategy, 'boom');
  assert.equal(A.errors, 1);
  assert.deepEqual(A.cmd, { throttle: 0, turn: 0, aim: null, fire: false, debug: null });
  near(A.x, 5.5, 1e-9, '抛异常时不移动');
  await quiet(() => run(world, SEC * 2));
  assert.equal(ofType(events, 'error').length, 1, '3 秒内不重复报');
  await quiet(() => run(world, 2000));
  assert.equal(calls, 61, '第 61 次异常后引擎不再调用它');
  assert.equal(A.errors, 61);
  assert.equal(ofType(events, 'error').length, 1, '第 1 条报出后 3 秒内就累计到 61 次，之后引擎不再调用 → 没有第二条可报');
  assert.equal(A.errors <= 60, false);
});

test('world：decide 返回 null / undefined / {} 都按空指令处理', () => {
  for (const ret of [null, undefined, {}]) {
    const { world, events } = arena([scripted('x', () => ret), idle('b')]);
    place(world, 0, 5.5, 5.5);
    run(world, 10);
    near(tank(world, 0).x, 5.5, 1e-9);
    assert.equal(ofType(events, 'error').length, 0);
    assert.equal(tank(world, 0).errors, 0);
  }
});

test('world：create 抛异常 → error 事件、坦克永久静止', async () => {
  const bad = { id: 'bad', name: '坏策略', params: {}, create() { throw new Error('create failed'); } };
  await quiet(() => {
    const { world, events } = makeWorld({ strategies: [bad, idle('b')] });
    const e = ofType(events, 'error')[0];
    assert.equal(e.message, 'create failed');
    assert.equal(e.team, 0);
    assert.equal(tank(world, 0).brain, null);
    assert.equal(tank(world, 0).errors, 1e9);
    startBattle(world);
    const x = tank(world, 0).x;
    run(world, 60);
    assert.equal(tank(world, 0).x, x);
    assert.equal(ofType(events, 'error').length, 1);
  });
});

test('world：cmd 含非有限数 → 按 0 处理并发 error 警告（列出字段），缺省字段不算', () => {
  const { world, events } = arena([scripted('nan', () => ({ throttle: NaN, turn: Infinity, aim: NaN, fire: true, debug: { moveTo: { x: NaN, y: 1 } } })), idle('b')]);
  const A = place(world, 0, 5.5, 5.5);
  run(world, 1);
  assert.deepEqual([A.cmd.throttle, A.cmd.turn, A.cmd.aim, A.cmd.fire], [0, 0, null, true], 'fire 不受影响');
  assert.deepEqual(A.cmd.debug, { moveTo: { x: NaN, y: 1 } });
  const w = ofType(events, 'error')[0];
  assert.equal(w.type, 'error');
  for (const s of ['throttle=NaN', 'turn=Infinity', 'aim=NaN', 'debug.moveTo']) assert.ok(w.message.includes(s), `警告应列出 ${s}：${w.message}`);
  near(A.x, 5.5, 1e-9, 'NaN 油门按 0 处理，不移动');
  assert.equal(ofType(events, 'fire').length, 1);
  run(world, 200);
  assert.ok(ofType(events, 'error').length <= 2, '每 3 秒最多一条');
});

test('world：字符串形式的油门/转向被强制转换；字符串 aim 不算数值 → 置空并警告', () => {
  const { world, events } = arena([scripted('s', () => ({ throttle: '0.5', turn: '-1', aim: '1.5', fire: 1 })), idle('b')]);
  const A = place(world, 0, 5.5, 5.5);
  run(world, 1);
  assert.equal(A.cmd.throttle, 0.5);
  assert.equal(A.cmd.turn, -1);
  assert.equal(A.cmd.aim, null, '字符串 aim 不算数值 → null');
  assert.equal(A.cmd.fire, true);
  const w = ofType(events, 'error');
  assert.equal(w.length, 1, 'aim 不是数值会被报告');
  assert.ok(w[0].message.includes('aim=1.5'), w[0].message);
});

// ====================================================================== 确定性 / 复现
test('world：同种子同策略 → 每一步状态完全一致；不同种子地图不同', () => {
  const mk = (seed) => {
    const { world } = makeWorld({ seed, strategies: [scripted('a', (o, api) => api.roam(o.self, o)), scripted('b', (o, api) => api.roam(o.self, o))] });
    run(world, 900);
    return world;
  };
  const a = mk('det'), b = mk('det'), c = mk('other');
  const snap = (w) => w.tanks.map((t) => [t.x, t.y, t.heading, t.turret, t.hp, t.speed, t.shots, t.kills]);
  assert.deepEqual(snap(a), snap(b));
  assert.equal(a.bullets.length, b.bullets.length);
  assert.notDeepEqual([...a.cells], [...c.cells]);
});

test('world：1v1 双方静止 → 同时被锁圈淘汰、平局（出生点等距，不会有某一队先死）', () => {
  for (const seed of ['idle-1', 'idle-2', 'idle-3']) {
    const { world, events } = makeWorld({ strategies: [idle('a'), idle('b')], seed });
    const steps = runUntil(world, (w) => w.state === 'over', 200, '锁圈结束');
    const re = lastOf(events, 'roundEnd');
    assert.equal(re.winner, null, `${seed}：静止互打应为平局`);
    assert.equal(re.reason, 'elimination');
    assert.equal(ofType(events, 'kill').length, 2);
    assert.ok(re.t > 100 && re.t < 180, `结束时刻 ${re.t}`);
    assert.ok(steps < 200 * SEC);
  }
});

// ====================================================================== 查询方法
test('world：cellAt / los / raycast / path', () => {
  const { world } = arena([idle('a'), idle('b')]);
  setCell(world, 10, 5, BRICK);
  assert.equal(world.cellAt(10.5, 5.5), BRICK);
  assert.equal(world.cellAt(3.2, 4.9), EMPTY);
  assert.equal(world.cellAt(-1, 5), STEEL, '界外按钢墙');
  assert.equal(world.cellAt(0, 0), STEEL);
  assert.equal(world.cellAt(32, 32), STEEL);
  assert.equal(world.los(5, 5.5, 15, 5.5), false, '被 (10,5) 的砖挡住');
  assert.equal(world.los(5, 6.5, 15, 6.5), true);
  assert.equal(world.los(5, 5.5, 9.9, 5.5), true);
  const r = world.raycast(5.5, 5.5, 0, 10);
  near(r.dist, 4.5, 0.1, '从 5.5 到砖墙 x=10 约 4.5 格');
  assert.deepEqual([r.hit, r.type], ['wall', BRICK]);
  assert.deepEqual(world.raycast(5.5, 5.5, Math.PI, 3), { dist: 3, hit: 'none', type: 0 });
  // 厚射线：中心线没挡、侧线更早撞墙 → 取最近（侧线在 y = 5.5 ± 0.9，(8,4) 的钢墙只挡 y ∈ [4,5) 的那条）
  setCell(world, 8, 4, STEEL);
  const thick = world.raycast(5.5, 5.5, 0, 10, 0.9);
  near(thick.dist, 2.5, 0.1, '侧线在 x=8 就撞上');
  assert.equal(thick.type, STEEL);
  assert.equal(thick.hit, 'wall');
  near(world.raycast(5.5, 5.5, 0, 10, 0.3).dist, 4.56, 0.1, 'halfWidth 0.3 时侧线在 y=5.2/5.8，不碰 (8,4)，仍打到 (10,5) 的砖');
  assert.equal(world.raycast(5.5, 5.5, 0, 10, 0).dist, world.raycast(5.5, 5.5, 0, 10, -1).dist, 'halfWidth ≤ 0 只发一条');
  // path：格中心路点，末尾是精确目标
  const p = world.path(5.5, 5.5, 12.5, 7.5);
  assert.ok(Array.isArray(p) && p.length >= 3);
  assert.deepEqual(p[p.length - 1], { x: 12.5, y: 7.5 });
  for (const q of p.slice(0, -1)) near(q.x % 1, 0.5, 1e-9, '格中心');
  assert.equal(world.path(5.5, 5.5, 12.5, 8.5).at(-1).x, 12.5, '目标在空格：末点是精确目标');
  // 目标在墙里：吸附到最近空格
  setCell(world, 10, 5, STEEL);
  const q2 = world.path(5.5, 5.5, 10.5, 5.5);
  assert.ok(q2 && q2.at(-1).x !== 10.5, `墙里的目标被挪到旁边的空格：${JSON.stringify(q2.at(-1))}`);
  // 目标周围 3 格全堵死（含外框角）：nearestFree 找不到落点 → null
  for (let y = 1; y <= 3; y++) for (let x = 1; x <= 3; x++) setCell(world, x, y, STEEL);
  assert.equal(world.path(5.5, 5.5, 0.5, 0.5), null, '目标附近 3 格内没有空格 → null');
  // 完全封死的目标
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (dx || dy) setCell(world, 20 + dx, 20 + dy, STEEL);
  assert.equal(world.path(5.5, 5.5, 20.5, 20.5), null);
});
