import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { STEP, CONFIG, DEFAULT_STRATEGY_ID } from '../../src/engine/config.js';
import { PUBLIC_CONFIG } from '../../src/engine/strategy_api.js';
import { arenaSizeFor } from '../../src/engine/map.js';

test('config：固定步长 60 Hz', () => {
  assert.equal(STEP, 1 / 60);
  assert.ok(Number.isFinite(STEP) && STEP > 0);
});

test('config：队伍名与配色一一对应、颜色分量在 [0,1]', () => {
  assert.equal(CONFIG.teams.length, 8);
  assert.equal(CONFIG.colors.length, CONFIG.teams.length);
  assert.equal(new Set(CONFIG.teams).size, 8, '队伍名不应重复');
  for (const c of CONFIG.colors) {
    assert.equal(c.length, 3);
    for (const v of c) assert.ok(v >= 0 && v <= 1 && Number.isFinite(v));
  }
  assert.equal(CONFIG.teams[0], '红队');
});

test('config：规则参数自洽', () => {
  const T = CONFIG.tank;
  assert.ok(T.maxHp > 0 && T.damage > 0 && T.maxHp / T.damage >= 4, '至少要 4 发以上才能击毁');
  assert.ok(T.maxSpeed > 0 && T.reverseSpeed > 0 && T.reverseSpeed < T.maxSpeed, '倒车应慢于前进');
  assert.ok(T.accel > 0 && T.turnRate > 0 && T.turretRate > T.turnRate, '炮塔应比车体转得快');
  assert.ok(T.fireCooldown > 0 && T.radius > 0);
  const B = CONFIG.bullet;
  assert.ok(B.speed > T.maxSpeed, '炮弹应快于坦克');
  assert.ok(B.speed * B.life > CONFIG.sensor.range, '射程应不小于感知半径，否则看见了也打不到');
  assert.ok(B.radius < T.radius);
  assert.ok(CONFIG.sensor.range > 0 && CONFIG.sensor.noise >= 0);
  assert.ok(CONFIG.round.timeLimit > CONFIG.round.countdown && CONFIG.round.countdown > 0);
  const Z = CONFIG.zone;
  assert.ok(Z.hold > 0 && Z.stepEvery > 0 && Z.ramp > 0 && Z.ramp <= Z.stepEvery, '一步收缩应在下一步开始前收完');
  assert.ok(Z.steps >= 1 && Z.minR > 0 && Z.dps > 0);
  assert.ok(Z.hold + Z.steps * Z.stepEvery + Z.ramp < CONFIG.round.timeLimit, '所有步应在回合结束前收完');
  const minHalf = arenaSizeFor(2) / 2;
  assert.ok(Z.minR < minHalf, '最小圈应小于场地半宽');
  assert.ok(T.maxHp / Z.dps < CONFIG.round.timeLimit, '圈外耗血致死时间应小于回合时限');
  const M = CONFIG.map;
  assert.ok(M.brickDensity >= 0 && M.steelDensity >= 0 && M.brickDensity + M.steelDensity < 0.5, '墙体密度应留出足够的通路');
  assert.ok(Number.isInteger(M.brickHp) && M.brickHp >= 1);
  assert.ok(M.steelLines >= 0);
});

test('config：PUBLIC_CONFIG 与引擎常量一致且冻结', () => {
  assert.ok(Object.isFrozen(PUBLIC_CONFIG));
  const T = CONFIG.tank;
  assert.equal(PUBLIC_CONFIG.maxHp, T.maxHp);
  assert.equal(PUBLIC_CONFIG.maxSpeed, T.maxSpeed);
  assert.equal(PUBLIC_CONFIG.reverseSpeed, T.reverseSpeed);
  assert.equal(PUBLIC_CONFIG.accel, T.accel);
  assert.equal(PUBLIC_CONFIG.turnRate, T.turnRate);
  assert.equal(PUBLIC_CONFIG.turretRate, T.turretRate);
  assert.equal(PUBLIC_CONFIG.fireCooldown, T.fireCooldown);
  assert.equal(PUBLIC_CONFIG.damage, T.damage);
  assert.equal(PUBLIC_CONFIG.tankHalfSize, T.radius);
  assert.equal(PUBLIC_CONFIG.bulletSpeed, CONFIG.bullet.speed);
  assert.equal(PUBLIC_CONFIG.bulletLife, CONFIG.bullet.life);
  assert.equal(PUBLIC_CONFIG.sensorRange, CONFIG.sensor.range);
  assert.equal(PUBLIC_CONFIG.sensorNoise, CONFIG.sensor.noise);
  assert.equal(PUBLIC_CONFIG.roundTimeLimit, CONFIG.round.timeLimit);
  assert.equal(PUBLIC_CONFIG.soundRange, 24);
  assert.ok(!('radius' in PUBLIC_CONFIG), '不暴露内部字段名');
  assert.ok(Object.keys(PUBLIC_CONFIG).length >= 15);
});

test('config：默认策略是 example 且文件存在', () => {
  assert.equal(DEFAULT_STRATEGY_ID, 'example');
  assert.ok(existsSync(new URL('../../strategies/example.js', import.meta.url)));
});
