// src/render/drawlist.js：实例数组的内存布局，以及 paintWorld 把世界画成哪些实例（数量、顺序、颜色、几何）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DrawList, SHAPE, STRIDE, paintWorld } from '../../src/render/drawlist.js';
import { BRICK, STEEL } from '../../src/engine/map.js';
import { CONFIG } from '../../src/engine/config.js';
import { mixColor } from '../../src/engine/math.js';
import { makeWorld, clearArena, setCell, place, tank } from '../helpers.mjs';

// ---- 小工具：实例数据是 Float32Array，所有数值比较都带容差（1e-5）----
const KEYS = ['r', 'g', 'b', 'a', 'x', 'y', 'w', 'h', 'rot', 'shape', 'p10', 'p11'];
const inst = (dl, i) => { const o = i * STRIDE, d = dl.data; return Object.fromEntries(KEYS.map((k, j) => [k, d[o + j]])); };
const all = (dl) => Array.from({ length: dl.count }, (_, i) => inst(dl, i));
const close = (a, b, eps = 1e-5) => Math.abs(a - b) <= eps;
const near = (a, b, what = 'value') => assert.ok(close(a, b), `${what}: ${a} ≉ ${b}`);
const nums = (got, want, what = '') => { assert.equal(got.length, want.length, what); got.forEach((v, i) => near(v, want[i], `${what}[${i}]`)); };
const same = (got, want, what = 'rgba') => nums(got, want, what);
/** 筛出中心落在 (x,y) 附近 r 范围内的实例 */
const at = (dl, x, y, r = 0.01) => all(dl).filter((s) => close(s.x, x, r) && close(s.y, y, r));
const countCells = (world, v) => world.cells.reduce((n, c) => n + (c === v ? 1 : 0), 0);
/** 清空场地 + 两辆车摆在固定位置：红车朝右（heading 0），蓝车朝下（π/2） */
function arena() {
  const { world } = makeWorld({ teams: 2 });
  clearArena(world);
  place(world, 0, 8.5, 8.5, { heading: 0, turret: 0 });
  place(world, 1, 20.5, 20.5, { heading: Math.PI / 2, turret: Math.PI / 2 });
  return world;
}

test('SHAPE / STRIDE：形状 id 与实例步长是固定值', () => {
  assert.deepEqual(SHAPE, { RECT: 0, CIRCLE: 1, RING: 2, DIAMOND: 3, TRIANGLE: 4, RECT_OUTLINE: 5, GLOW: 6 });
  assert.equal(STRIDE, 12);
});

test('DrawList.push：12 个 float 的布局 = rgba, xywh, rot, shape, 0, 0', () => {
  const dl = new DrawList();
  dl.push(1, 2, 3, 4, 0.5, SHAPE.RING, [0.1, 0.2, 0.3, 0.4]);
  nums([...dl.data.slice(0, 12)], [0.1, 0.2, 0.3, 0.4, 1, 2, 3, 4, 0.5, 2, 0, 0], '布局');
  assert.equal(dl.count, 1);
  assert.equal(dl.data.length, 16000 * STRIDE, '默认容量 16000 个实例');
});

test('DrawList.push：颜色只给 rgb 时 alpha 默认 1；显式 alpha 原样保留', () => {
  const dl = new DrawList();
  dl.push(0, 0, 1, 1, 0, SHAPE.RECT, [1, 0, 0]);
  assert.equal(dl.data[3], 1);
  dl.push(0, 0, 1, 1, 0, SHAPE.RECT, [1, 0, 0, 0]);
  assert.equal(dl.data[12 + 3], 0);
});

test('DrawList：超过 max 的实例被丢弃，不抛错也不越界；reset 后 count 归零并复用槽位', () => {
  const dl = new DrawList(2);
  assert.equal(dl.data.length, 2 * STRIDE);
  dl.rect(0, 0, 1, 1, [1, 1, 1]); dl.rect(1, 0, 1, 1, [1, 1, 1]); dl.rect(2, 0, 1, 1, [1, 1, 1]);
  assert.equal(dl.count, 2);
  assert.equal(inst(dl, 1).x, 1, '第 3 个实例没有写入');
  dl.reset();
  assert.equal(dl.count, 0);
  dl.rect(3, 0, 1, 1, [1, 1, 1]);
  assert.equal(dl.count, 1);
  assert.equal(inst(dl, 0).x, 3);
});

test('DrawList 基本图元：shape 与 w/h/rot 的约定', () => {
  const dl = new DrawList();
  const c = [1, 1, 1];
  dl.rect(1, 1, 2, 3, c);                 // rot 默认 0
  dl.rect(1, 1, 2, 3, c, 0.7);            // 可带旋转
  dl.circle(2, 2, 4, c);                  // 圆 / 环 / 辉光：w = h = 直径，rot = 0
  dl.ring(3, 3, 5, c);
  dl.glow(4, 4, 6, c);
  dl.diamond(5, 5, 7, 8, c, 0.3);         // 菱形：宽高可不同
  const s = all(dl);
  nums(s.map((x) => x.shape), [SHAPE.RECT, SHAPE.RECT, SHAPE.CIRCLE, SHAPE.RING, SHAPE.GLOW, SHAPE.DIAMOND], 'shape');
  nums(s.map((x) => x.w), [2, 2, 4, 5, 6, 7], 'w');
  nums(s.map((x) => x.h), [3, 3, 4, 5, 6, 8], 'h');
  nums(s.map((x) => x.rot), [0, 0.7, 0, 0, 0, 0.3], 'rot');
  nums(s.map((x) => x.x), [1, 1, 2, 3, 4, 5], 'x');
  nums(s.map((x) => x.y), [1, 1, 2, 3, 4, 5], 'y');
  assert.ok(s.every((x) => x.a === 1 && x.p10 === 0 && x.p11 === 0));
});

test('DrawList.line：用旋转矩形画线段——中点、长度、角度；零长度不画', () => {
  const dl = new DrawList();
  dl.line(0, 0, 3, 4, 0.2, [1, 0, 0]);
  dl.line(1, 1, 1, 5, 0.1, [1, 0, 0]);                 // 竖直：角度 π/2
  dl.line(2, 2, 2, 2, 0.1, [1, 0, 0]);                 // 零长度：丢弃
  dl.line(5, 5, 5 + 1e-5, 5, 0.1, [1, 0, 0]);          // 长度 < 1e-4：丢弃
  assert.equal(dl.count, 2);
  const [a, b] = all(dl);
  assert.equal(a.shape, SHAPE.RECT);
  nums([a.x, a.y, a.w, a.h], [1.5, 2, 5, 0.2], '斜线');
  near(a.rot, Math.atan2(4, 3), '角度');
  nums([b.x, b.y, b.w, b.h], [1, 3, 4, 0.1], '竖线');
  near(b.rot, Math.PI / 2, '竖直角度');
});

// ---------------------------------------------------------------- paintWorld
test('paintWorld：清空场地 = 外框钢墙×7 + 每辆活车（辉光 1 + 车体 13 + 血条 2）', () => {
  const world = arena();
  const dl = new DrawList();
  paintWorld(dl, world, { time: 0 });
  const steel = countCells(world, STEEL);
  assert.ok(steel > 0 && countCells(world, BRICK) === 0);
  assert.equal(dl.count, steel * 7 + 2 * (1 + 13 + 2));
  // 顺序：队伍辉光最前（队伍色、alpha 0.22、直径 2.2），然后才是墙体
  const [g0, g1, w0] = all(dl);
  assert.equal(g0.shape, SHAPE.GLOW);
  nums([g0.x, g0.y, g0.w, g0.h], [8.5, 8.5, 2.2, 2.2], '红队辉光');
  same([g0.r, g0.g, g0.b, g0.a], [1, 0.34, 0.34, 0.22], '红队辉光色');
  nums([g1.x, g1.y], [20.5, 20.5], '蓝队辉光位置');
  same([g1.r, g1.g, g1.b, g1.a], [0.3, 0.62, 1, 0.22], '蓝队辉光色');
  assert.equal(w0.shape, SHAPE.RECT, '第一个钢格 (0,0) 的底色矩形');
  nums([w0.x, w0.y, w0.w, w0.h], [0.5, 0.5, 0.98, 0.98], '钢格');
});

test('paintWorld 墙体：砖格 4 个实例（受损 5 个，底色变深并加菱形裂纹），钢格 7 个实例', () => {
  const world = arena();
  setCell(world, 5, 5, BRICK);
  setCell(world, 6, 5, BRICK);
  world.brickHp[5 * world.w + 6] = CONFIG.map.brickHp - 1;      // 受损砖
  setCell(world, 7, 5, STEEL);
  const dl = new DrawList();
  paintWorld(dl, world, { time: 0 });
  assert.equal(dl.count, countCells(world, STEEL) * 7 + 4 + 5 + 2 * 16);

  const brick = at(dl, 5.5, 5.5, 0.3);
  assert.equal(brick.length, 4);
  const base = brick.find((s) => close(s.w, 0.98) && close(s.h, 0.98));
  assert.ok(base, '砖格应有 0.98×0.98 的底色矩形');
  same([base.r, base.g, base.b, base.a], [0.74, 0.36, 0.22, 1], '完好砖');
  assert.deepEqual(brick.filter((s) => s.shape === SHAPE.DIAMOND), []);
  const mortar = brick.filter((s) => close(s.x, 5.5) && close(s.h, 0.07));
  assert.equal(mortar.length, 1, '一条横向灰缝');
  const joints = brick.filter((s) => close(s.w, 0.07) && close(s.h, 0.45));
  assert.deepEqual(joints.map((s) => [close(s.x, 5.25), close(s.y, 5.24)]), [[true, true], [false, false]], '两条竖向灰缝一上一下错开');
  nums([joints[1].x, joints[1].y], [5.75, 5.76], '第二条竖向灰缝');

  const damaged = at(dl, 6.5, 5.5, 0.3);
  assert.equal(damaged.length, 5);
  assert.equal(damaged[0].shape, SHAPE.RECT);
  same([damaged[0].r, damaged[0].g, damaged[0].b, damaged[0].a], [0.52, 0.25, 0.15, 1], '受损砖底色');
  const crack = damaged.find((s) => s.shape === SHAPE.DIAMOND);
  nums([crack.x, crack.y, crack.w, crack.h, crack.rot], [6.5, 5.5, 0.5, 0.5, 0.6], '裂纹');
  same([crack.r, crack.g, crack.b, crack.a], [0.15, 0.07, 0.05, 0.7], '裂纹色');

  const steelCell = at(dl, 7.5, 5.5, 0.4);
  assert.equal(steelCell.length, 7);
  assert.deepEqual(steelCell.map((s) => s.shape).sort(), [SHAPE.CIRCLE, SHAPE.CIRCLE, SHAPE.CIRCLE, SHAPE.CIRCLE, SHAPE.RECT, SHAPE.RECT, SHAPE.RECT_OUTLINE].sort());
  const outline = steelCell.find((s) => s.shape === SHAPE.RECT_OUTLINE);
  nums([outline.w, outline.h], [0.86, 0.86], '钢描边');
  same([outline.r, outline.g, outline.b], [0.4, 0.45, 0.55], '钢描边色');
  const plate = steelCell.find((s) => s.shape === SHAPE.RECT && close(s.w, 0.98));
  same([plate.r, plate.g, plate.b], [0.6, 0.65, 0.74], '钢板底色');
  const hi = steelCell.find((s) => s.shape === SHAPE.RECT && close(s.w, 0.26));
  nums([hi.x, hi.y, hi.w, hi.h, hi.rot], [7.2, 5.2, 0.26, 0.06, -0.78], '左上高光');
  same([hi.r, hi.g, hi.b], [0.86, 0.9, 0.98], '高光色');
  for (const [rx, ry] of [[-0.3, -0.3], [0.3, -0.3], [-0.3, 0.3], [0.3, 0.3]]) {
    const rivet = steelCell.find((s) => s.shape === SHAPE.CIRCLE && close(s.x, 7.5 + rx) && close(s.y, 5.5 + ry));
    assert.ok(rivet, `铆钉 ${rx},${ry}`);
    nums([rivet.w, rivet.h], [0.13, 0.13], `铆钉 ${rx},${ry}`);
  }
});

test('paintWorld 活车：13 个实例，履带贴着车体（偏移 0.34），颜色由队伍色混合而来', () => {
  const world = arena();
  const dl = new DrawList();
  paintWorld(dl, world, { time: 0 });
  const list = all(dl);
  const start = 2 + countCells(world, STEEL) * 7;           // 辉光 2 + 墙体
  const body = list.slice(start, start + 13);
  assert.equal(body.length, 13);
  const [shadow, treadL, treadR, treadLL, treadLR, dark, base, strip, barrel, brake, turretDark, turretLight, turretBase] = body;
  const col = tank(world, 0).color;                           // [1, 0.34, 0.34]
  assert.equal(shadow.shape, SHAPE.CIRCLE);
  nums([shadow.x, shadow.y, shadow.w], [8.56, 8.58, 1.05], '地面阴影');
  same([shadow.r, shadow.g, shadow.b, shadow.a], [0, 0, 0, 0.35], '阴影色');
  // heading 0 → 履带在车体上下两侧 0.34 处（垂直于朝向），长 0.9 宽 0.22
  for (const t of [treadL, treadR, treadLL, treadLR]) assert.equal(t.shape, SHAPE.RECT);
  nums([treadL.x, treadL.y, treadL.w, treadL.h, treadL.rot], [8.5, 8.84, 0.9, 0.22, 0], '左侧履带');
  nums([treadR.x, treadR.y], [8.5, 8.16], '右侧履带');
  nums([treadLL.x, treadLL.y, treadLL.w, treadLL.h], [8.5, 8.88, 0.8, 0.07], '左侧履带浅纹');
  nums([treadLR.x, treadLR.y], [8.5, 8.12], '右侧履带浅纹');
  same([treadL.r, treadL.g, treadL.b], [0.4, 0.42, 0.48], '履带色');
  same([treadLL.r, treadLL.g, treadLL.b], [0.58, 0.6, 0.66], '履带浅纹色');
  nums([dark.x, dark.y, dark.w, dark.h, dark.rot], [8.5, 8.5, 0.78, 0.66, 0], '车体暗边');
  nums([base.w, base.h], [0.64, 0.52], '车体主色块');
  same([base.r, base.g, base.b, base.a], [...col, 1], '车体主色');
  same([dark.r, dark.g, dark.b], mixColor(col, [0, 0, 0], 0.45), '车体暗边色');
  nums([strip.x, strip.y, strip.w, strip.h], [8.8, 8.5, 0.1, 0.46], '车头高光条');
  same([strip.r, strip.g, strip.b], mixColor(col, [1, 1, 1], 0.4), '高光条色');
  nums([barrel.x, barrel.y, barrel.w, barrel.h], [8.9, 8.5, 0.64, 0.15], '炮管');
  same([barrel.r, barrel.g, barrel.b], [0.07, 0.07, 0.09], '炮管色');
  nums([brake.x, brake.w, brake.h], [9.2, 0.1, 0.24], '炮口制退器');
  nums([turretDark.w, turretLight.w, turretBase.w], [0.62, 0.5, 0.34], '炮塔三层直径');
  for (const t of [turretDark, turretLight, turretBase]) { assert.equal(t.shape, SHAPE.CIRCLE); nums([t.x, t.y], [8.5, 8.5], '炮塔位置'); }
  same([turretDark.r, turretDark.g, turretDark.b], mixColor(col, [0, 0, 0], 0.45), '炮塔暗层');
  same([turretLight.r, turretLight.g, turretLight.b], mixColor(col, [1, 1, 1], 0.4), '炮塔亮层');
  // 血条层在所有车体之后（两辆活车 → 4 个实例，前两个是红队的）
  const n = list.length;
  const [hpBg, hpFill] = list.slice(n - 4, n - 2);
  assert.equal(list[n - 1].y > 19 && list[n - 1].y < 20, true, '最后一个是蓝队的血条填充');
  nums([hpBg.x, hpBg.y, hpBg.w, hpBg.h], [8.5, 7.72, 0.96, 0.15], '血条底');
  same([hpBg.r, hpBg.g, hpBg.b, hpBg.a], [0, 0, 0, 0.65], '血条底色');
  nums([hpFill.y, hpFill.w, hpFill.h], [7.72, 0.92, 0.1], '血条填充');
});

test('paintWorld 残骸：阵亡车辆 6 个实例（无辉光、无车体、无血条）', () => {
  const world = arena();
  tank(world, 1).alive = false;
  const dl = new DrawList();
  paintWorld(dl, world, { time: 0 });
  assert.equal(dl.count, countCells(world, STEEL) * 7 + 1 * (1 + 13 + 2) + 6);
  const list = all(dl);
  assert.equal(list.filter((s) => s.shape === SHAPE.GLOW && close(s.x, 20.5)).length, 0, '阵亡车没有队伍辉光');
  assert.equal(list.filter((s) => close(s.x, 20.5) && close(s.y, 19.72)).length, 0, '阵亡车没有血条');
  const [scorch, treadA, treadB, hull, deck, barrel] = list.slice(1, 7);   // 红队辉光之后
  assert.equal(scorch.shape, SHAPE.CIRCLE);
  nums([scorch.x, scorch.y, scorch.w, scorch.h], [20.5, 20.5, 1.3, 1.3], '焦痕');
  same([scorch.r, scorch.g, scorch.b, scorch.a], [0, 0, 0, 0.45], '焦痕色');
  // heading π/2 → 履带在左右两侧 ±0.3
  nums([treadA.x, treadA.y, treadA.w, treadA.h], [20.2, 20.5, 0.86, 0.2], '残骸履带 A');
  nums([treadB.x, treadB.y], [20.8, 20.5], '残骸履带 B');
  near(treadA.rot, Math.PI / 2, '残骸履带角度');
  same([treadA.r, treadA.g, treadA.b, treadA.a], [0.09, 0.09, 0.1, 1], '残骸履带色');
  nums([hull.w, hull.h], [0.7, 0.62], '残骸车体');
  same([hull.r, hull.g, hull.b], [0.17, 0.17, 0.19], '残骸车体色');
  near(hull.rot, Math.PI / 2, '残骸车体角度');
  nums([deck.w, deck.h], [0.44, 0.44], '残骸炮塔');
  same([deck.r, deck.g, deck.b, deck.a], [0.24, 0.22, 0.22, 1], '残骸炮塔色');
  // 炮管沿炮塔朝向（π/2 → 向下）偏 0.3
  nums([barrel.x, barrel.y, barrel.w, barrel.h], [20.5, 20.8, 0.5, 0.12], '残骸炮管');
  near(barrel.rot, Math.PI / 2, '残骸炮管角度');
});

test('paintWorld 血条：>50% 绿、>25% 黄、其余红；长度与位置随血量比例变化', () => {
  const world = arena();
  const GREEN = [0.3, 0.85, 0.45, 1], YELLOW = [1, 0.8, 0.3, 1], RED = [1, 0.35, 0.3, 1];
  const fillFor = (hp) => {
    place(world, 0, 8.5, 8.5, { heading: 0, turret: 0, hp });
    const dl = new DrawList();
    paintWorld(dl, world, { time: 0 });
    const fills = all(dl).filter((s) => close(s.y, 7.72) && close(s.h, 0.1));
    assert.equal(fills.length, 1);
    return fills[0];
  };
  for (const [hp, color] of [[100, GREEN], [51, GREEN], [50, YELLOW], [26, YELLOW], [25, RED], [1, RED]]) {
    const f = fillFor(hp);
    same([f.r, f.g, f.b, f.a], color, `hp=${hp} 的血条色`);
  }
  const half = fillFor(50);
  nums([half.x, half.w], [8.5 - 0.23, 0.46], '半血：x = t.x − 0.46 + 0.46×f，w = 0.92×f');
  const full = fillFor(100);
  nums([full.x, full.w], [8.5, 0.92], '满血');
  const low = fillFor(25);
  nums([low.x, low.w], [8.5 - 0.46 + 0.46 * 0.25, 0.92 * 0.25], '25 血');
});

test('paintWorld 炮弹：辉光 + 尾迹线 + 弹芯；速度为零时没有尾迹', () => {
  const world = arena();
  world.bullets.push({ x: 10, y: 12, vx: 14, vy: 0, color: [1, 0.5, 0] });
  world.bullets.push({ x: 14, y: 16, vx: 14, vy: 14, color: [0.2, 1, 0.4] });
  world.bullets.push({ x: 18, y: 20, vx: 0, vy: 0, color: [1, 1, 1] });
  const dl = new DrawList();
  paintWorld(dl, world, { time: 0 });
  assert.equal(dl.count, countCells(world, STEEL) * 7 + 2 * 16 + 3 + 3 + 2);
  const b0 = at(dl, 10, 12, 0.3);
  assert.equal(b0.length, 3);
  const [glow, trail, core] = b0;                                  // 炮弹层内顺序：辉光、尾迹、弹芯
  assert.deepEqual([glow.shape, trail.shape, core.shape], [SHAPE.GLOW, SHAPE.RECT, SHAPE.CIRCLE]);
  nums([glow.w, glow.h], [1.1, 1.1], '炮弹辉光');
  same([glow.r, glow.g, glow.b, glow.a], [1, 0.5, 0, 0.55], '炮弹辉光色');
  nums([trail.x, trail.y, trail.w, trail.h, trail.rot], [9.755, 12, 0.49, 0.12, 0], '尾迹：长 = |v|×0.035，在炮弹后方');
  same([trail.r, trail.g, trail.b, trail.a], [1, 0.5, 0, 0.5], '尾迹色');
  nums([core.w, core.h], [0.26, 0.26], '弹芯');
  same([core.r, core.g, core.b, core.a], [1, 0.98, 0.9, 1], '弹芯色');
  const b1 = at(dl, 14, 16, 0.6);
  const diag = b1.find((s) => s.shape === SHAPE.RECT);
  nums([diag.w, diag.h], [Math.hypot(14, 14) * 0.035, 0.12], '斜向尾迹长度');
  near(diag.rot, Math.PI / 4, '斜向尾迹角度');
  nums([diag.x, diag.y], [14 - 0.245, 16 - 0.245], '斜向尾迹中点');
  assert.equal(at(dl, 18, 20, 0.3).filter((s) => s.shape === SHAPE.RECT).length, 0, '零速度没有尾迹');
  assert.equal(at(dl, 18, 20, 0.3).length, 2);
});

test('paintWorld 粒子：glow/smoke/rect/其它 各自的尺寸与透明度随剩余寿命衰减；particles:false 不画', () => {
  const world = arena();
  world.particles.push(
    { kind: 'glow', x: 3, y: 4, size: 0.5, color: [1, 0.8, 0.2], life: 0.5, maxLife: 1 },
    { kind: 'smoke', x: 5, y: 6, size: 0.4, color: [0.3, 0.3, 0.3], life: 1, maxLife: 2 },
    { kind: 'rect', x: 7, y: 8, size: 0.3, color: [0.9, 0.1, 0.1], life: 1, maxLife: 4, rot: 0.7 },
    { kind: 'circle', x: 9, y: 10, size: 0.2, color: [0.1, 0.9, 0.1], life: 3, maxLife: 4 },
    { kind: 'spark', x: 11, y: 12, size: 0.1, color: [0.1, 0.1, 0.9], life: 0, maxLife: 1 },   // 未知种类按圆处理；寿命耗尽 → alpha 0
  );
  const base = countCells(world, STEEL) * 7 + 2 * 16;
  const dl = new DrawList();
  paintWorld(dl, world, { time: 0 });
  assert.equal(dl.count, base + 5, '粒子层在血条之后');
  const [glow, smoke, rect, circle, spark] = all(dl).slice(base);
  assert.deepEqual([glow.shape, smoke.shape, rect.shape, circle.shape, spark.shape], [SHAPE.GLOW, SHAPE.GLOW, SHAPE.RECT, SHAPE.CIRCLE, SHAPE.CIRCLE]);
  nums([glow.w, glow.h], [1.0, 1.0], 'glow 直径 = size×2');
  same([glow.r, glow.g, glow.b, glow.a], [1, 0.8, 0.2, 0.45], 'glow：alpha = 0.9 × life/maxLife');
  nums([smoke.w, smoke.h, smoke.a], [0.88, 0.88, 0.225], 'smoke：直径 ×2.2，alpha = 0.45 × 0.5');
  nums([rect.x, rect.y, rect.w, rect.h, rect.rot, rect.a], [7, 8, 0.3, 0.18, 0.7, 0.25], 'rect 粒子');
  nums([circle.w, circle.a], [0.4, 0.75], 'circle 粒子');
  nums([spark.w, spark.a], [0.2, 0], '寿命耗尽的粒子 alpha 为 0（渲染器会跳过）');
  const off = new DrawList();
  paintWorld(off, world, { time: 0, particles: false });
  assert.equal(off.count, base);
});

test('paintWorld intent 覆盖层：感知环 + 炮塔指向线 + 目标/移动目标标记 + 朝向三角；阵亡车画 X', () => {
  const world = arena();
  const t0 = tank(world, 0);
  t0.cmd = { debug: { target: { x: 12, y: 9 }, moveTo: { x: 6, y: 6 } } };
  tank(world, 1).alive = false;
  const base = countCells(world, STEEL) * 7 + 1 * 16 + 6;
  const dl = new DrawList();
  paintWorld(dl, world, { time: 2, intent: true });
  assert.equal(dl.count, base + 3 + 2 + 3 + 2, '活车 3 + 目标 2 + 移动目标 3 + 阵亡 X 2');
  // 顺序：感知环、指向线、朝向三角、目标菱形、目标环、移动连线、移动环、移动点，然后是阵亡车的 X
  const [sense, aim, nose, tgtDiamond, tgtRing, mvLine, mvRing, mvDot, x1, x2] = all(dl).slice(base);
  const col = t0.color;
  assert.deepEqual([sense.shape, aim.shape, tgtDiamond.shape, tgtRing.shape, mvLine.shape, mvRing.shape, mvDot.shape, nose.shape], [SHAPE.RING, SHAPE.RECT, SHAPE.DIAMOND, SHAPE.RING, SHAPE.RECT, SHAPE.RING, SHAPE.CIRCLE, SHAPE.TRIANGLE]);
  assert.equal(sense.w, CONFIG.sensor.range * 2, '感知环直径 = 2 × 感知半径');
  same([sense.r, sense.g, sense.b, sense.a], [...col, 0.06], '感知环色');
  // 炮塔朝右：从 0.6 到 6，长 5.4，中点 3.3
  nums([aim.x, aim.y, aim.w, aim.h, aim.rot], [11.8, 8.5, 5.4, 0.05, 0], '炮塔指向线');
  same([aim.r, aim.g, aim.b, aim.a], [...col, 0.25], '指向线色');
  nums([tgtDiamond.x, tgtDiamond.y, tgtDiamond.w, tgtDiamond.h, tgtDiamond.rot], [12, 9, 0.7, 0.7, 4], '目标菱形随时间旋转（time×2）');
  same([tgtDiamond.r, tgtDiamond.g, tgtDiamond.b, tgtDiamond.a], [...col, 0.95], '目标菱形色');
  nums([tgtRing.w, tgtRing.a], [1.1, 0.5], '目标环');
  nums([mvLine.x, mvLine.y, mvLine.w, mvLine.h], [7.25, 7.25, Math.hypot(2.5, 2.5), 0.035], '移动目标连线');
  near(mvLine.rot, -3 * Math.PI / 4, '移动目标连线角度');
  same([mvLine.r, mvLine.g, mvLine.b, mvLine.a], [1, 1, 1, 0.08], '连线为淡白');
  nums([mvRing.w, mvRing.a], [0.5, 0.7], '移动目标环');
  nums([mvDot.w, mvDot.a], [0.16, 0.9], '移动目标点');
  nums([nose.x, nose.y, nose.w, nose.h, nose.rot], [9.5, 8.5, 0.5, 0.3, 0], '朝向三角在车头前方 1 格');
  same([nose.r, nose.g, nose.b, nose.a], [...col, 0.8], '朝向三角色');
  // 没有 cmd.debug 时：感知环 + 指向线 + 朝向三角（朝向三角不依赖 debug；曾因写在 `if (!dbg) continue` 之后而漏画）
  t0.cmd = null;
  const dl0 = new DrawList();
  paintWorld(dl0, world, { time: 2, intent: true });
  assert.equal(dl0.count, base + 3 + 2);
  assert.deepEqual(all(dl0).slice(base).map((s) => s.shape), [SHAPE.RING, SHAPE.RECT, SHAPE.TRIANGLE, SHAPE.RECT, SHAPE.RECT]);
  t0.cmd = { debug: {} };
  const dl1 = new DrawList();
  paintWorld(dl1, world, { time: 2, intent: true });
  assert.equal(dl1.count, base + 3 + 2, '空 debug 与 null 一样');
  // moveTo 坐标非有限数时不画移动目标
  t0.cmd = { debug: { target: { x: 12, y: 9 }, moveTo: { x: NaN, y: 6 } } };
  const dl2 = new DrawList();
  paintWorld(dl2, world, { time: 2, intent: true });
  assert.equal(dl2.count, base + 3 + 2 + 2);
  // 默认不画覆盖层
  const dl3 = new DrawList();
  paintWorld(dl3, world, { time: 0 });
  assert.equal(dl3.count, base);
});

test('paintWorld 阵亡标记：阵亡车位置画一个红色 X（两条对角线）', () => {
  const world = arena();
  tank(world, 1).alive = false;
  const base = countCells(world, STEEL) * 7 + 16 + 6;
  const dl = new DrawList();
  paintWorld(dl, world, { time: 0, intent: true });
  const tail = all(dl).slice(base);
  assert.equal(dl.count, base + 3 + 2, '活车：感知环 + 指向线 + 朝向三角（无 cmd.debug 也画）；阵亡车：X 两笔');
  const [x1, x2] = tail.slice(3);
  for (const x of [x1, x2]) {
    assert.equal(x.shape, SHAPE.RECT);
    nums([x.x, x.y, x.w, x.h], [20.5, 20.5, Math.hypot(1, 1), 0.14], 'X 线段：从 (−0.5,−0.5) 到 (+0.5,+0.5)');
    same([x.r, x.g, x.b, x.a], [1, 0.3, 0.3, 0.6], 'X 颜色');
  }
  near(x1.rot, Math.PI / 4, 'X 第一笔角度'); near(x2.rot, -Math.PI / 4, 'X 第二笔角度');
});

test('paintWorld 全量合法性：shape 都在 SHAPE 取值内，颜色分量有限且在 [0,1]，坐标与尺寸有限', () => {
  const world = arena();
  setCell(world, 5, 5, BRICK); setCell(world, 6, 5, BRICK); world.brickHp[5 * world.w + 6] = 1; setCell(world, 7, 5, STEEL);
  const t0 = tank(world, 0);
  t0.cmd = { debug: { target: { x: 12, y: 9 }, moveTo: { x: 6, y: 6 } } };
  t0.flash = 0.3; t0.cooldown = CONFIG.tank.fireCooldown;        // 触发命中闪白 + 炮口辉光
  tank(world, 1).alive = false;
  world.bullets.push({ x: 10, y: 12, vx: 14, vy: -7, color: [1, 0.5, 0] });
  world.particles.push({ kind: 'glow', x: 3, y: 4, size: 0.5, color: [1, 0.8, 0.2], life: 0.5, maxLife: 1 });
  const dl = new DrawList();
  paintWorld(dl, world, { time: 1.5, intent: true });
  const shapes = new Set(Object.values(SHAPE));
  const list = all(dl);
  assert.ok(list.length > 100);
  for (const s of list) {
    assert.ok(shapes.has(s.shape), `非法 shape ${s.shape}`);
    for (const k of ['r', 'g', 'b', 'a']) assert.ok(Number.isFinite(s[k]) && s[k] >= 0 && s[k] <= 1, `颜色 ${k}=${s[k]} 越界`);
    for (const k of ['x', 'y', 'w', 'h', 'rot']) assert.ok(Number.isFinite(s[k]), `${k} 非有限数`);
    assert.ok(s.w >= 0 && s.h >= 0, '尺寸不能为负');
    assert.equal(s.p10, 0); assert.equal(s.p11, 0);
  }
  // 闪白与炮口辉光确实被画出来
  const flash = list.find((s) => s.shape === SHAPE.RECT && close(s.w, 0.82) && close(s.h, 0.7) && s.a === 1);
  assert.ok(flash, '命中闪白（alpha = min(1, flash×6) = 1）');
  const muzzle = list.find((s) => s.shape === SHAPE.GLOW && close(s.w, 1.0) && close(s.a, 0.8));
  assert.ok(muzzle, '开火后坐力辉光');
  nums([muzzle.x, muzzle.y], [8.5 + 0.8, 8.5], '炮口辉光在炮口方向 0.8 处');
});
