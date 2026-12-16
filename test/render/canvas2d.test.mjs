// src/render/canvas2d.js：Canvas2D 后备渲染器。用记录调用的假 canvas / ctx 跑 render()，
// 断言：每个实例恰好一次绘制、变换与视图一致、各形状的路径、地板缓存、辉光精灵缓存、锁圈绘制。
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Canvas2DRenderer } from '../../src/render/canvas2d.js';
import { SHAPE, STRIDE } from '../../src/render/drawlist.js';
import { computeView } from '../../src/render/view.js';
import { makeWorld, clearArena, place, tank } from '../helpers.mjs';

// ---- 假 ctx：方法调用与 fillStyle/strokeStyle/lineWidth/globalAlpha 赋值都记进 calls ----
const METHODS = ['setTransform', 'translate', 'rotate', 'save', 'restore', 'beginPath', 'closePath', 'moveTo', 'lineTo', 'rect', 'roundRect', 'arc', 'fill', 'stroke', 'fillRect', 'strokeRect', 'clearRect', 'clip', 'drawImage'];
const PROPS = ['fillStyle', 'strokeStyle', 'lineWidth', 'globalAlpha'];
function makeCtx({ roundRect = true } = {}) {
  const calls = [];
  const ctx = { calls };
  for (const p of PROPS) Object.defineProperty(ctx, p, { get: () => ctx[`_${p}`], set: (v) => { ctx[`_${p}`] = v; calls.push([p, v]); } });
  for (const m of METHODS) ctx[m] = (...args) => { calls.push([m, ...args]); };
  if (!roundRect) delete ctx.roundRect;
  ctx.createRadialGradient = (...args) => { const stops = []; calls.push(['createRadialGradient', ...args, stops]); return { addColorStop: (o, c) => stops.push([o, c]) }; };
  return ctx;
}
let created = [];                                                   // document.createElement('canvas') 创建过的画布
function makeCanvas(clientWidth = 640, clientHeight = 480, opts) {
  const ctx = makeCtx(opts);
  return { clientWidth, clientHeight, width: 0, height: 0, getContextCalls: 0, ctx, getContext(type, o) { this.getContextCalls++; this.getType = type; this.opts = o; return this.ctx; } };
}
beforeEach(() => {
  created = [];
  globalThis.window = { devicePixelRatio: 1 };
  globalThis.document = { createElement: (tag) => { assert.equal(tag, 'canvas'); const c = makeCanvas(); created.push(c); return c; } };
});
afterEach(() => { delete globalThis.window; delete globalThis.document; });

// ---- 断言辅助（实例数据是 Float32Array，用容差比较）----
const near = (a, b, what = 'value') => assert.ok(Math.abs(a - b) <= 1e-4, `${what}: ${a} ≉ ${b}`);
const instances = (dl) => Array.from({ length: dl.count }, (_, i) => { const o = i * STRIDE, d = dl.data; return { r: d[o], g: d[o + 1], b: d[o + 2], a: d[o + 3], x: d[o + 4], y: d[o + 5], w: d[o + 6], h: d[o + 7], rot: d[o + 8], shape: d[o + 9] }; });
const drawn = (dl) => instances(dl).filter((s) => s.a > 0.003);     // alpha ≤ 0.003 的实例会被跳过
const shapeName = (id) => Object.keys(SHAPE).find((k) => SHAPE[k] === id);
/** 渲染器把实例颜色变成字符串的规则（与源码 rgba() 相同），期望值一律由实例值算出 */
const rgba = (s) => `rgba(${(s.r * 255) | 0},${(s.g * 255) | 0},${(s.b * 255) | 0},${s.a.toFixed(3)})`;
/** 主画布调用按 translate 切段：每段对应一个实例（translate 之后、下一次 setTransform 之前） */
function segments(calls) {
  const segs = [];
  let cur = null;
  for (const c of calls) { if (c[0] === 'translate') { cur = [c]; segs.push(cur); } else if (cur && c[0] !== 'setTransform') cur.push(c); }
  return segs;
}
const beforeInstances = (calls) => { const i = calls.findIndex((c) => c[0] === 'translate'); return calls.slice(0, i < 0 ? calls.length : i).filter((c) => c[0] !== 'setTransform'); };
const count = (calls, name) => calls.filter((c) => c[0] === name).length;
const ops = (seg) => seg.slice(1).filter((c) => METHODS.includes(c[0])).map((c) => c[0]);   // 段内的绘制操作序列（不含属性赋值）
const prop = (seg, name) => { const c = seg.filter((x) => x[0] === name).pop(); return c && c[1]; };

/** 两辆活车的清空场地（32×32），视图 640×480、inset 16 → scale 14, ox 96, oy 16 */
function scene({ zone = false } = {}) {
  const { world } = makeWorld({ teams: 2 });
  clearArena(world);
  place(world, 0, 8.5, 8.5, { heading: 0, turret: 0 });
  place(world, 1, 20.5, 20.5, { heading: Math.PI / 2, turret: Math.PI / 2 });
  world.zoneEnabled = zone;
  world.zone = world._zoneAt(0);
  const canvas = makeCanvas();
  const r = new Canvas2DRenderer(canvas);
  const view = r.computeView(world.w, world.h);
  return { world, canvas, r, view, s: view.scale, ox: view.ox, oy: view.oy };
}

test('构造：同步画布尺寸、创建一块离屏地板画布、名称与实例容量', () => {
  const canvas = makeCanvas(640, 480);
  const r = new Canvas2DRenderer(canvas);
  assert.equal(r.name, 'Canvas2D');
  assert.deepEqual([r.width, r.height, r.dpr], [640, 480, 1]);
  assert.equal(r.dl.max, 16000);
  assert.equal(canvas.getContextCalls, 1);
  assert.deepEqual([canvas.getType, canvas.opts], ['2d', { alpha: false }]);
  assert.equal(created.length, 1, '构造时只创建地板画布');
  assert.equal(r.floor, created[0]);
  assert.equal(r.floorKey, '', '地板还没画过');
  assert.equal(r.glows.size, 0);
  // resize：尺寸没变 → false；变了 → true 并更新
  assert.equal(r.resize(), false);
  canvas.clientWidth = 800;
  assert.equal(r.resize(), true);
  assert.deepEqual([r.width, canvas.width], [800, 800]);
});

test('computeView：先 resize 再计算，结果与共用的 computeView() 完全一致', () => {
  const canvas = makeCanvas(640, 480);
  const r = new Canvas2DRenderer(canvas);
  canvas.clientWidth = 500;                                         // 改了 CSS 尺寸但还没同步
  const v = r.computeView(32, 32);
  assert.equal(r.width, 500, 'computeView 内部先 resize()');
  assert.deepEqual(v, computeView({ width: 500, height: 480, dpr: 1 }, 32, 32));
  const v2 = r.computeView(36, 36, { left: 100, right: 0, top: 0, bottom: 0 });
  assert.deepEqual(v2, computeView(r, 36, 36, { left: 100, right: 0, top: 0, bottom: 0 }));
});

test('render：先整块贴地板（drawImage），主画布不用 clearRect；每个实例一次 translate + 一次绘制', () => {
  const { world, r, view, s, ox, oy } = scene();
  r.render(world, view, { time: 0 });
  const calls = r.ctx.calls;
  const first = calls.findIndex((c) => c[0] === 'drawImage');
  assert.ok(first > 0 && calls[first][1] === r.floor, '第一件事是把地板画布贴到主画布');
  assert.deepEqual(calls[first].slice(2), [0, 0]);
  assert.equal(count(calls, 'clearRect'), 0, '源码不调用 clearRect（地板整块覆盖）');
  assert.equal(count(calls, 'fillRect'), 0, '主画布不直接 fillRect（棋盘格在地板画布里）');
  const list = drawn(r.dl), segs = segments(calls);
  assert.equal(segs.length, list.length, '绘制段数 = 未被跳过的实例数');
  assert.equal(count(calls, 'translate'), list.length);
  assert.equal(count(calls, 'setTransform'), list.length + 2, '开头一次 + 每个实例一次 + 结尾一次');
  assert.equal(count(calls, 'rotate'), list.filter((x) => x.rot !== 0).length, '只有 rot ≠ 0 的实例调用 rotate');
  // 第一个实例是红队辉光：translate 到世界坐标 → 画布坐标，globalAlpha 设为实例 alpha 再复位
  const [g0, g1] = list;
  assert.deepEqual([shapeName(g0.shape), shapeName(g1.shape)], ['GLOW', 'GLOW']);
  assert.deepEqual(segs[0][0], ['translate', g0.x * s + ox, g0.y * s + oy]);
  near(segs[0][0][1], 215, 'x = 8.5×14 + 96'); near(segs[0][0][2], 135, 'y = 8.5×14 + 16');
  assert.deepEqual(ops(segs[0]), ['drawImage']);
  const [alphaSet, draw, alphaReset] = segs[0].slice(1);
  assert.deepEqual([alphaSet, alphaReset], [['globalAlpha', g0.a], ['globalAlpha', 1]]);
  assert.equal(draw[1], r.glows.get('31,10,10'), '精灵按量化颜色 (r×31|0, g×31|0, b×31|0) 缓存');
  const hw = (g0.w * s) / 2;
  near(draw[4], 30.8, '宽'); near(draw[5], 30.8, '高'); near(draw[2], -hw, '左'); near(draw[3], -hw, '上');
  // 结尾把变换复位
  assert.deepEqual(calls[calls.length - 1], ['setTransform', 1, 0, 0, 1, 0, 0]);
  assert.deepEqual(calls[0], ['setTransform', 1, 0, 0, 1, 0, 0]);
});

test('render：实例 alpha ≤ 0.003 的不画（也没有为它创建辉光精灵）', () => {
  const { world, r, view } = scene();
  world.particles.push({ kind: 'smoke', x: 12, y: 12, size: 0.5, color: [0.5, 0.5, 0.5], life: 0.001, maxLife: 1 });   // alpha ≈ 0.00045
  r.render(world, view, { time: 0 });
  const skipped = instances(r.dl).filter((x) => x.a <= 0.003);
  assert.equal(skipped.length, 1);
  assert.equal(shapeName(skipped[0].shape), 'GLOW');
  assert.equal(segments(r.ctx.calls).length, drawn(r.dl).length);
  assert.equal(r.dl.count, drawn(r.dl).length + 1);
  assert.equal(r.glows.has('15,15,15'), false, '被跳过的辉光没有精灵');
  assert.deepEqual([...r.glows.keys()].sort(), ['31,10,10', '9,19,31'], '只剩两队的队伍辉光精灵');
});

test('render 形状映射：CIRCLE/RING/DIAMOND/TRIANGLE/RECT_OUTLINE/RECT 各自的路径与线宽', () => {
  const { world, r, view, s } = scene();
  const t0 = tank(world, 0);
  t0.heading = 0.5;                                                // 朝向三角按车体朝向旋转
  t0.cmd = { debug: { target: { x: 12, y: 9 }, moveTo: { x: 6, y: 6 } } };
  tank(world, 1).alive = false;
  r.render(world, view, { time: 0, intent: true });
  const list = drawn(r.dl), segs = segments(r.ctx.calls);
  assert.equal(segs.length, list.length);
  const segOf = (shape, nth = 0) => { const idx = list.map((x, i) => (x.shape === SHAPE[shape] ? i : -1)).filter((i) => i >= 0)[nth]; return { inst: list[idx], seg: segs[idx] }; };

  // CIRCLE：残骸焦痕 → arc(0,0,rmin) + fill；fillStyle = rgba(r,g,b,a.toFixed(3))
  const c = segOf('CIRCLE');
  near(c.inst.w, 1.3, '焦痕直径');
  assert.deepEqual(ops(c.seg), ['beginPath', 'arc', 'fill']);
  near(c.seg[3][3], (1.3 * s) / 2, '圆半径 = min(w,h)/2 × scale');
  assert.deepEqual(c.seg[3].slice(4), [0, Math.PI * 2]);
  assert.equal(prop(c.seg, 'fillStyle'), 'rgba(0,0,0,0.450)');
  assert.equal(rgba(c.inst), 'rgba(0,0,0,0.450)');

  // RING：感知环（直径 26 格）→ 线宽钳在 0.08×scale；移动目标小环 → 线宽 0.12×rmin
  const big = segOf('RING', 0);
  assert.deepEqual(ops(big.seg), ['beginPath', 'arc', 'stroke']);
  near(big.inst.w, 26, '感知环直径');
  near(prop(big.seg, 'lineWidth'), 0.08 * s * 2, '粗环线宽 = 2×min(0.12×rmin, 0.08×scale)');
  near(big.seg.find((x) => x[0] === 'arc')[3], 26 * s / 2 - 0.08 * s, '环半径 = max(0.1, rmin − t)');
  assert.equal(prop(big.seg, 'strokeStyle'), 'rgba(255,86,86,0.060)', '环用队伍色');
  const small = segOf('RING', 2);                                    // 第 3 个环 = 移动目标小环（直径 0.5）
  near(small.inst.w, 0.5, '小环直径');
  near(prop(small.seg, 'lineWidth'), 0.12 * (0.5 * s / 2) * 2, '细环线宽 = 2×0.12×rmin');
  near(small.seg.find((x) => x[0] === 'arc')[3], (0.5 * s) / 2 - 0.12 * (0.5 * s) / 2, '细环半径');

  // DIAMOND：目标菱形 → 四个顶点 (hw,0)(0,hh)(-hw,0)(0,-hh)；rot = time×2 = 0 → 没有 rotate
  const d = segOf('DIAMOND');
  const hw = (d.inst.w * s) / 2, hh = (d.inst.h * s) / 2;
  assert.deepEqual(ops(d.seg), ['beginPath', 'moveTo', 'lineTo', 'lineTo', 'lineTo', 'closePath', 'fill']);
  assert.deepEqual(d.seg.slice(3, 7).map((x) => x.slice(1)), [[hw, 0], [0, hh], [-hw, 0], [0, -hh]]);
  assert.equal(d.seg[1][0], 'fillStyle', 'fillStyle 在路径之前设置');
  assert.equal(rgba(d.inst), 'rgba(255,86,86,0.950)');

  // TRIANGLE：朝向三角（带旋转）→ rotate(rot) 后画 (hw,0)(-hw,hh)(-hw,-hh)
  const t = segOf('TRIANGLE');
  const thw = (t.inst.w * s) / 2, thh = (t.inst.h * s) / 2;
  assert.deepEqual(ops(t.seg), ['rotate', 'beginPath', 'moveTo', 'lineTo', 'lineTo', 'closePath', 'fill']);
  assert.deepEqual(t.seg[1], ['rotate', 0.5], 'rot = 车体朝向');
  assert.deepEqual(t.seg.slice(4, 7).map((x) => x.slice(1)), [[thw, 0], [-thw, thh], [-thw, -thh]]);

  // RECT_OUTLINE：钢格描边 → strokeRect(-hw+t, -hh+t, w-2t, h-2t)
  const o = segOf('RECT_OUTLINE');
  assert.deepEqual(ops(o.seg), ['strokeRect']);
  const ohw = (o.inst.w * s) / 2, ohh = (o.inst.h * s) / 2, ot = Math.min(Math.max(Math.min(ohw, ohh) * 0.15, (1 / s) * 1.2), 0.08 * s);
  assert.deepEqual(o.seg.find((x) => x[0] === 'strokeRect').slice(1), [-ohw + ot, -ohh + ot, o.inst.w * s - 2 * ot, o.inst.h * s - 2 * ot]);
  assert.equal(prop(o.seg, 'strokeStyle'), rgba(o.inst));
  assert.equal(prop(o.seg, 'strokeStyle'), 'rgba(102,114,140,1.000)', 'steelDark');
  near(prop(o.seg, 'lineWidth'), ot * 2, '描边线宽');

  // RECT（默认分支）：血条填充 → beginPath + roundRect(圆角 0.56×rmin) + fill
  const hpIdx = list.findIndex((x) => x.shape === SHAPE.RECT && Math.abs(x.w - 0.92) < 1e-4 && Math.abs(x.h - 0.1) < 1e-4);
  assert.ok(hpIdx >= 0, '满血血条填充');
  const hp = list[hpIdx], seg = segs[hpIdx];
  const rhw = (hp.w * s) / 2, rhh = (hp.h * s) / 2;
  assert.deepEqual(ops(seg), ['beginPath', 'roundRect', 'fill']);
  near(seg.find((x) => x[0] === 'roundRect')[5], Math.min(rhw, rhh) * 0.56, '圆角半径');
  assert.equal(prop(seg, 'fillStyle'), 'rgba(76,216,114,1.000)', '满血糖 = rgb(76,216,114)');
  assert.equal(rgba(hp), 'rgba(76,216,114,1.000)');
});

test('render：ctx 没有 roundRect 时矩形退回 rect()', () => {
  const canvas = makeCanvas(640, 480, { roundRect: false });
  const r = new Canvas2DRenderer(canvas);
  const { world } = makeWorld({ teams: 2 });
  clearArena(world);
  world.zoneEnabled = false; world.zone = world._zoneAt(0);
  const view = r.computeView(world.w, world.h);
  r.render(world, view, { time: 0 });
  const rects = drawn(r.dl).filter((x) => x.shape === SHAPE.RECT).length;
  const calls = r.ctx.calls;
  assert.equal(count(calls, 'roundRect'), 0);
  assert.equal(count(calls, 'rect'), rects, '每个 RECT 实例一次 rect()');
  assert.equal(segments(calls).length, drawn(r.dl).length);
});

test('地板缓存：同样的视图只画一次；视图或世界尺寸变化才重画；内容 = 棋盘格 + 网格 + 暗角', () => {
  const { world, r, view } = scene();
  r.render(world, view, { time: 0 });
  r.render(world, view, { time: 1 });
  assert.equal(r.floor.getContextCalls, 1, '两次 render 只画一次地板');
  assert.deepEqual([r.floor.width, r.floor.height], [640, 480]);
  const g = r.floor.ctx.calls;
  assert.equal(count(g, 'fillRect'), world.w * world.h + 2, '每格一个 fillRect + 背景 + 暗角');
  assert.equal(g[0][0], 'fillStyle'); assert.equal(g[0][1], '#05070b', '背景色');
  assert.deepEqual(g[1], ['fillRect', 0, 0, 640, 480]);
  const clipAt = g.findIndex((c) => c[0] === 'clip');
  assert.deepEqual(g[clipAt - 1], ['rect', 96, 16, 448, 448], '裁剪到竞技场区域');
  assert.equal(g[clipAt - 2][0], 'beginPath');
  assert.equal(g[clipAt - 3][0], 'save');
  assert.equal(count(g, 'clip'), 1);
  assert.deepEqual([count(g, 'save'), count(g, 'restore')], [1, 1]);
  const checker = g.slice(clipAt + 1).filter((c) => c[0] === 'fillRect');
  assert.deepEqual(checker[0], ['fillRect', 96, 16, 14.5, 14.5], '格 (0,0) 左上角 = (ox, oy)，边长 scale+0.5');
  assert.deepEqual(checker[1], ['fillRect', 110, 16, 14.5, 14.5], '格 (1,0)：x = ox + 1×scale');
  assert.deepEqual(checker[world.w], ['fillRect', 96, 30, 14.5, 14.5], '格 (0,1)：换行 y = oy + 1×scale');
  assert.equal(checker.length, world.w * world.h + 1, '所有格 + 最后的暗角矩形');
  assert.deepEqual(checker[checker.length - 1], ['fillRect', 96, 16, 448, 448], '暗角盖住整个竞技场');
  const styleBefore = (call) => g[g.indexOf(call) - 1][1];
  assert.deepEqual([0, 1, 2, world.w].map((i) => styleBefore(checker[i])), ['rgb(19,22,27)', 'rgb(23,26,32)', 'rgb(19,22,27)', 'rgb(23,26,32)'], '相邻格交错明暗');
  assert.equal(count(g, 'stroke'), 2, '细网格 + 主网格');
  assert.deepEqual(g.filter((c) => c[0] === 'lineWidth').map((c) => c[1]), [Math.max(1, (1 / 14) * 0.7), Math.max(1.2, (1 / 14) * 1.1)]);
  assert.equal(count(g, 'moveTo'), 2 * (33 + 5), '细网格 33 竖 + 33 横，主网格每 8 格 5 竖 + 5 横');
  assert.deepEqual(g.filter((c) => c[0] === 'moveTo').slice(0, 2), [['moveTo', 96, 16], ['moveTo', 110, 16]], '细网格从 (ox, oy) 开始，间距 = scale');
  assert.deepEqual(g.filter((c) => c[0] === 'moveTo').slice(66, 68), [['moveTo', 96, 16], ['moveTo', 208, 16]], '主网格间距 = 8×scale');
  const grad = g.find((c) => c[0] === 'createRadialGradient');
  assert.deepEqual(grad.slice(1, 7), [96 + 224, 16 + 224, 32 * 14 * 0.3, 96 + 224, 16 + 224, 32 * 14 * 0.72], '暗角渐变：中心 = 竞技场中心');
  assert.deepEqual(grad[7], [[0, 'rgba(0,0,0,0)'], [1, 'rgba(0,0,0,0.5)']]);
  assert.equal(g[g.length - 1][0], 'restore');
  // 视图变化（缩放）→ 重画
  const view2 = { ...view, scale: view.scale * 0.5 };
  r.render(world, view2, { time: 0 });
  assert.equal(r.floor.getContextCalls, 2);
  assert.ok(r.floorKey.startsWith('32x32|7.0000|'), r.floorKey);
  // 世界尺寸变化（4 方地图 36×36）→ 重画
  const { world: w4 } = makeWorld({ teams: 4 });
  w4.zoneEnabled = false;
  r.render(w4, view2, { time: 0 });
  assert.equal(r.floor.getContextCalls, 3);
  assert.ok(r.floorKey.startsWith('36x36|'));
  assert.equal(r.floor, created[0], '地板画布始终复用构造时那一块（后面创建的都是辉光精灵）');
});

test('辉光精灵：按量化后的颜色缓存（每色一块 128×128 径向渐变），复用时不重建', () => {
  const { world, r, view } = scene();
  world.bullets.push({ x: 12, y: 12, vx: 14, vy: 0, color: [1, 0.5, 0] });
  world.particles.push({ kind: 'glow', x: 3, y: 3, size: 0.3, color: [1, 0.5, 0], life: 1, maxLife: 1 });   // 与炮弹同色 → 同一个精灵
  r.render(world, view, { time: 0 });
  const glows = drawn(r.dl).filter((x) => x.shape === SHAPE.GLOW);
  const keys = new Set(glows.map((x) => `${(x.r * 31) | 0},${(x.g * 31) | 0},${(x.b * 31) | 0}`));
  assert.deepEqual([...keys].sort(), ['31,10,10', '31,15,0', '9,19,31'], '红队 + 蓝队队伍辉光 + 橙色（炮弹与粒子共用）');
  assert.equal(glows.length, 4, '红、蓝、炮弹、粒子四个辉光实例');
  assert.equal(r.glows.size, keys.size, '三种颜色三块精灵');
  assert.equal(created.length, 1 + keys.size, '地板 1 块 + 每种辉光色 1 块');
  for (const c of created.slice(1)) {
    assert.deepEqual([c.width, c.height], [128, 128]);
    const stops = c.ctx.calls.find((x) => x[0] === 'createRadialGradient')[7];
    assert.deepEqual(stops.map((x) => x[0]), [0, 0.35, 0.6, 0.85, 1]);
    assert.deepEqual(stops.map((x) => x[1].split(',')[3]), ['1.000)', '0.690)', '0.340)', '0.110)', '0.000)'], '中心不透明 → 边缘透明');
    assert.deepEqual(c.ctx.calls[c.ctx.calls.length - 1], ['fillRect', 0, 0, 128, 128]);
  }
  r.render(world, view, { time: 1 });
  assert.equal(created.length, 1 + keys.size, '第二次 render 不再创建精灵');
});

test('锁圈：圈外红色调（evenodd 填充）+ 边界亮红环；下一步收缩前 5 秒内或收缩中再画预告环', () => {
  const { world, r, view, s, ox, oy } = scene({ zone: true });
  const z = world.zone;
  assert.equal(z.active, true);
  r.render(world, view, { time: 0 });                                 // battleTime 0：下一步在 40 s 后 → 无预告
  let pre = beforeInstances(r.ctx.calls);
  const zx = z.x * s + ox, zy = z.y * s + oy, zr = z.r * s;
  assert.deepEqual([zx, zy], [320, 240], '圈心 = 场地中心 → 画布坐标');
  assert.ok(pre.some((c) => c[0] === 'fillStyle' && c[1] === 'rgba(255, 40, 40, 0.14)'));
  const fillIdx = pre.findIndex((c) => c[0] === 'fill');
  assert.deepEqual(pre[fillIdx].slice(1), ['evenodd']);
  assert.deepEqual(pre[fillIdx - 3][0], 'beginPath');
  assert.deepEqual(pre[fillIdx - 2], ['rect', 0, 0, 640, 480], '整个画布');
  assert.deepEqual(pre[fillIdx - 1], ['arc', zx, zy, zr, 0, Math.PI * 2, true], '逆时针圆 = 挖洞');
  assert.equal(pre.filter((c) => c[0] === 'stroke').length, 1, '只有边界环，没有预告环');
  const ringIdx = pre.findIndex((c) => c[0] === 'stroke');
  assert.deepEqual(pre[ringIdx - 1], ['arc', zx, zy, zr, 0, Math.PI * 2]);
  assert.deepEqual([pre[ringIdx - 4][0], pre[ringIdx - 3][0], pre[ringIdx - 2][0]], ['strokeStyle', 'lineWidth', 'beginPath']);
  assert.equal(pre[ringIdx - 4][1], 'rgba(255, 80, 70, 0.9)');
  near(pre[ringIdx - 3][1], Math.max(2, 0.2 * s), '边界环线宽');

  r.ctx.calls.length = 0;                                             // 调用记录跨 render 累积：每轮只看本轮
  world.battleTime = 36;                                              // nextT = 40 → 4 s 后收缩 → 预告
  r.render(world, view, { time: 36 });
  pre = beforeInstances(r.ctx.calls);
  assert.equal(pre.filter((c) => c[0] === 'stroke').length, 2, '预告环出现');
  const p = pre.lastIndexOf(pre.filter((c) => c[0] === 'stroke')[1]);
  assert.deepEqual(pre[p - 1], ['arc', zx, zy, z.nextR * s, 0, Math.PI * 2]);
  assert.equal(pre[p - 4][1], 'rgba(255, 150, 130, 0.45)');
  near(pre[p - 3][1], Math.max(1, 0.08 * s), '预告环线宽');

  world.battleTime = 30;                                              // 10 s 后才收缩，但标记 ramping → 也预告
  world.zone = { ...z, ramping: true };
  r.ctx.calls.length = 0;
  r.render(world, view, { time: 30 });
  assert.equal(beforeInstances(r.ctx.calls).filter((c) => c[0] === 'stroke').length, 2);

  world.zoneEnabled = false;                                          // 关闭锁圈 → 什么都不画
  world.zone = world._zoneAt(30);
  r.ctx.calls.length = 0;
  r.render(world, view, { time: 30 });
  assert.deepEqual(beforeInstances(r.ctx.calls).filter((c) => c[0] === 'stroke' || c[0] === 'fill'), []);
});

test('尺寸为 0 时 render 直接返回，不碰画布', () => {
  const { world, r, view } = scene();
  r.width = 0;
  r.render(world, view, { time: 0 });
  assert.equal(r.ctx.calls.length, 0);
  assert.equal(r.dl.count, 0, '连绘制列表都没有填');
});
