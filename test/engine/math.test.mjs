import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TAU, PI, HALF_PI, norm, angDiff, clamp, lerp, dist, rotateToward, mixColor } from '../../src/engine/math.js';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `期望 ${a} ≈ ${b}（误差 ≤ ${eps}）`);

test('math：常量', () => {
  assert.equal(TAU, 2 * Math.PI);
  assert.equal(HALF_PI, PI / 2);
});

test('math：norm 归一化到 (-π, π]', () => {
  assert.equal(norm(0), 0);
  assert.equal(norm(PI), PI);
  assert.equal(norm(-PI), -PI);           // 实现对 -π 保持 -π（不映射到 +π）
  near(norm(TAU), 0);
  near(norm(3 * PI), PI);
  near(norm(-3 * PI), -PI);
  near(norm(PI / 2 + TAU * 5), PI / 2);
  near(norm(-PI / 2 - TAU * 5), -PI / 2);
  for (const a of [0.3, -2.9, 5.5, -100.25]) {
    const n = norm(a);
    assert.ok(n > -PI && n <= PI, `norm(${a}) = ${n} 应在 (-π, π]`);
    near(Math.sin(n), Math.sin(a), 1e-9);
    near(Math.cos(n), Math.cos(a), 1e-9);
  }
});

test('math：angDiff 取最短有符号角度', () => {
  near(angDiff(0, PI / 2), PI / 2);
  near(angDiff(PI / 2, 0), -PI / 2);
  near(angDiff(0, 3 * PI / 2), -PI / 2);  // 转过去更近的方向是负的
  near(angDiff(0.1, 0.1 + TAU * 3), 0);
  near(angDiff(-3, 3), 6 - TAU);          // |diff| = 2π − 6 ≈ 0.283 < π，符号跟 norm 一致
  for (const [a, b] of [[0.3, 1.7], [-2.5, 2.4], [3.1, -3.1]]) near(angDiff(a, b), -angDiff(b, a));
});

test('math：clamp / lerp / dist', () => {
  assert.equal(clamp(5, -1, 1), 1);
  assert.equal(clamp(-5, -1, 1), -1);
  assert.equal(clamp(0.3, -1, 1), 0.3);
  assert.equal(lerp(0, 10, 0.25), 2.5);
  assert.equal(lerp(4, 4, 0.7), 4);
  assert.equal(dist(0, 0, 3, 4), 5);
  assert.equal(dist(2, 2, 2, 2), 0);
});

test('math：rotateToward 每步最多转 maxStep', () => {
  near(rotateToward(0, 1.0, 0.3), 0.3);
  near(rotateToward(0, -1.0, 0.3), -0.3);
  near(rotateToward(0, 0.2, 0.3), 0.2);         // 目标在一步之内：直接到达
  near(rotateToward(3.0, -3.0, 0.3), -3.0);         // 跨过 ±π 走最短方向（只需 0.283 < 0.3），一步到达，结果归一化到 (-π, π]
  near(rotateToward(1, 1, 1), 1);
});

test('math：mixColor 逐分量插值', () => {
  assert.deepEqual(mixColor([0, 0, 0], [1, 1, 1], 0.5), [0.5, 0.5, 0.5]);
  assert.deepEqual(mixColor([1, 0.34, 0.34], [1, 1, 1], 0), [1, 0.34, 0.34]);
  assert.deepEqual(mixColor([1, 0, 0], [0, 1, 0], 1), [0, 1, 0]);
  assert.deepEqual(mixColor([0.5, 0.5, 0.5], [1.5, 1.5, 1.5], 0.25), [0.75, 0.75, 0.75]);
});
