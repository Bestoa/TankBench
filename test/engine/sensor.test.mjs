import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, idle, startBattle, clearArena, setCell, place, tank, observe } from '../helpers.mjs';
import { CONFIG, STEP } from '../../src/engine/config.js';
import { STEEL } from '../../src/engine/map.js';
import { angDiff } from '../../src/engine/math.js';

const S = CONFIG.sensor;
const near = (a, b, eps = 1e-9, msg = '') => assert.ok(Math.abs(a - b) <= eps, `${msg}期望 ${a} ≈ ${b}（误差 ≤ ${eps}）`);
function scene() {
  const { world, events } = makeWorld({ teams: 3, strategies: [idle('a'), idle('b'), idle('c')] });
  clearArena(world);
  startBattle(world);
  place(world, 0, 5.5, 5.5);
  return { world, events };
}

test('sensor：视野内且有视线的敌人——距离/方位/相对角精确，坐标带 ±0.12 噪声', () => {
  const { world } = scene();
  const A = tank(world, 0), B = place(world, 1, 10.5, 8.5, { heading: 1, turret: 2, speed: 1 });
  B.vx = Math.cos(1); B.vy = Math.sin(1);          // vx/vy 由引擎在移动时更新，这里直接给定
  const obs = observe(world, A);
  assert.equal(obs.enemies.length, 1);
  const e = obs.enemies[0];
  assert.equal(e.id, B.id);
  assert.equal(e.team, 1);
  near(e.dist, Math.hypot(3, 5), 1e-9, 'dist 是真实距离');
  near(e.angle, Math.atan2(3, 5), 1e-12);
  near(e.relAngle, angDiff(A.heading, e.angle), 1e-12);
  near(e.heading, 1, 1e-12);
  near(e.turret, 2, 1e-12);
  near(e.vx, Math.cos(1), 1e-12);
  near(e.vy, Math.sin(1), 1e-12);
  assert.equal(e.hp, 100);
  for (const k of ['x', 'y']) assert.ok(Math.abs(e[k] - B[k]) <= S.noise + 1e-9, `${k} 噪声应 ≤ ${S.noise}`);
  // 每次观测噪声不同
  const o2 = observe(world, A).enemies[0];
  assert.ok(o2.x !== e.x || o2.y !== e.y);
});

test('sensor：超出感知半径、被墙挡住、已阵亡的坦克都看不见', () => {
  const { world } = scene();
  const A = tank(world, 0);
  place(world, 1, 5.5 + S.range + 0.5, 5.5);
  assert.equal(observe(world, A).enemies.length, 0, '13.5 格外看不见');
  place(world, 1, 5.5 + S.range - 0.5, 5.5);
  assert.equal(observe(world, A).enemies.length, 1, '12.5 格内看得见');
  setCell(world, 9, 5, STEEL);
  assert.equal(observe(world, A).enemies.length, 0, '隔着一堵墙看不见');
  setCell(world, 9, 5, 0);
  const B = place(world, 1, 10.5, 5.5);
  B.alive = false;
  assert.equal(observe(world, A).enemies.length, 0, '阵亡的不算');
});

test('sensor：盟友不需要视线、不带噪声', () => {
  const { world } = scene();
  const A = tank(world, 0);
  setCell(world, 9, 5, STEEL);
  const ally = { ...tank(world, 1), id: 99, team: 0, x: 10.5, y: 5.5 };
  world.tanks.push(ally);
  const obs = observe(world, A);
  assert.equal(obs.allies.length, 1);
  assert.equal(obs.allies[0].id, 99);
  assert.equal(obs.allies[0].x, 10.5, '盟友坐标无噪声');
  assert.equal(obs.allies[0].y, 5.5);
  assert.equal(obs.enemies.length, 0);
  assert.equal(obs.aliveTeams, 3);
});

test('sensor：来袭炮弹靠听觉——不需要视线、限感知半径、不含本队的', () => {
  const { world } = scene();
  const A = tank(world, 0);
  world.bullets.push({ id: 1, x: 9.5, y: 5.5, vx: -14, vy: 0, team: 1 }, { id: 2, x: 5.5 + S.range + 1, y: 5.5, vx: 0, vy: 0, team: 1 }, { id: 3, x: 6.5, y: 5.5, vx: 0, vy: 0, team: 0 });
  setCell(world, 8, 5, STEEL);
  const obs = observe(world, A);
  assert.equal(obs.bullets.length, 1, '只剩 4 格外那颗：远的和本队的都不算');
  const b = obs.bullets[0];
  near(b.dist, 4, 1e-9);
  near(b.angle, Math.PI, 1e-12, 'angle = 炮弹运动方向');
  assert.deepEqual([b.x, b.y, b.vx, b.vy, b.team], [9.5, 5.5, -14, 0, 1]);
});

test('sensor：枪声 24 格内可听见——只给方向/距离/时刻，不含本队', () => {
  const { world } = scene();
  const A = tank(world, 0);
  world.sounds.push({ x: 15.5, y: 5.5, t: 1.2, team: 1 }, { x: 5.5 + 25, y: 5.5, t: 1.2, team: 1 }, { x: 6.5, y: 5.5, t: 1.2, team: 0 });
  const obs = observe(world, A);
  assert.equal(obs.sounds.length, 1);
  const s = obs.sounds[0];
  assert.deepEqual([s.dist, s.t], [10, 1.2]);
  near(s.angle, 0, 1e-12);
  assert.deepEqual(Object.keys(s).sort(), ['angle', 'dist', 't'], '不给声源坐标');
});

test('sensor：self / arena / walls / wallAt / aliveTeams / time / lastHit', () => {
  const { world } = scene();
  const A = tank(world, 0);
  A.cooldown = 0.3;
  A.blocked = 0.25;
  run1(world);
  const obs = observe(world, A);
  assert.equal(obs.self.id, A.id);
  assert.equal(obs.self.team, 0);
  assert.equal(obs.self.hp, 100);
  assert.equal(obs.self.maxHp, CONFIG.tank.maxHp);
  near(obs.self.cooldown, 0.3 - STEP, 1e-9);
  assert.equal(obs.self.inZone, true);
  assert.equal(typeof obs.self.blocked, 'number');
  for (const k of ['x', 'y', 'heading', 'turret', 'speed', 'vx', 'vy']) assert.equal(typeof obs.self[k], 'number', `self.${k}`);
  assert.deepEqual(obs.arena, { w: 34, h: 34 }, '3 方地图 34×34');
  assert.equal(obs.walls, world.cells, 'walls 就是引擎的格子数组（只读约定）');
  setCell(world, 9, 5, STEEL);
  assert.equal(obs.wallAt(9.5, 5.5), STEEL, 'wallAt 接受浮点坐标');
  assert.equal(obs.wallAt(3, 3), 0);
  assert.equal(obs.wallAt(0, 0), STEEL);
  assert.equal(obs.aliveTeams, 3);
  tank(world, 2).alive = false;
  assert.equal(observe(world, A).aliveTeams, 2);
  assert.equal(obs.dt, STEP);
  assert.equal(obs.time, world.battleTime);
  assert.equal(obs.lastHit, null);
  A.lastHit = { byTeam: 1, time: 0.5, angle: 0.25 };
  const lh = observe(world, A).lastHit;
  assert.deepEqual(lh, { byTeam: 1, time: 0.5, angle: 0.25 });
  assert.notEqual(lh, A.lastHit, '给的是副本');
});

test('sensor：zone 字段——半径保留两位小数、带下一步预告、未启用时 active = false', () => {
  const { world } = scene();
  const A = tank(world, 0);
  const z = observe(world, A).zone;
  for (const k of ['x', 'y', 'r', 'ramping', 'nextT', 'nextR', 'hold', 'stepEvery', 'steps', 'minR', 'dps', 'active']) assert.ok(k in z, `zone.${k}`);
  assert.deepEqual([z.x, z.y, z.hold, z.stepEvery, z.steps, z.minR, z.dps, z.active, z.ramping, z.nextT], [17, 17, 40, 10, 12, 5, 6, true, false, 40], '圈心 = 场地中心');
  assert.equal(z.r, Math.round(world.zone.r * 100) / 100);
  assert.equal(z.nextR, Math.round(world.zone.nextR * 100) / 100);
  world.zoneEnabled = false;
  world.zone = world._zoneAt(0);
  assert.equal(observe(world, A).zone.active, false);
});

function run1(world) { world.step(STEP); }
