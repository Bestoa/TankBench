// 角度约定：弧度；0 = 向右（东），正值顺时针（世界坐标 y 向下）
export const TAU = Math.PI * 2;
export const PI = Math.PI;
export const HALF_PI = Math.PI / 2;

/** 归一化到 (-π, π] */
export function norm(a) {
  a %= TAU;
  if (a > Math.PI) a -= TAU;
  else if (a < -Math.PI) a += TAU;
  return a;
}

/** 从 from 转到 to 的最短有符号角度 */
export function angDiff(from, to) {
  return norm(to - from);
}

export function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
export function lerp(a, b, t) { return a + (b - a) * t; }
export function dist(ax, ay, bx, by) { return Math.hypot(bx - ax, by - ay); }

/** 把 cur 朝 target 最多旋转 maxStep */
export function rotateToward(cur, target, maxStep) {
  return norm(cur + clamp(angDiff(cur, target), -maxStep, maxStep));
}

export function mixColor(a, b, t) {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}
