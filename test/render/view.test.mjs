// src/render/view.js：画布尺寸同步（dpr、取整、只在变化时写）与"竞技场居中放入可用区域"的视图计算。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeView, syncSize } from '../../src/render/view.js';

const near = (a, b, what = 'value') => assert.ok(Math.abs(a - b) <= 1e-9, `${what}: ${a} ≉ ${b}`);
const nearAll = (view, want) => { for (const [k, v] of Object.entries(want)) near(view[k], v, k); };

/** 临时打桩 window.devicePixelRatio，用完恢复（Node 里本来没有 window） */
function withWindow(value, fn) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const prev = globalThis.window;
  globalThis.window = value;
  try { return fn(); } finally { if (had) globalThis.window = prev; else delete globalThis.window; }
}
const fakeCanvas = (clientWidth, clientHeight) => ({ clientWidth, clientHeight, width: 0, height: 0 });
/** 世界是否正好贴满可用区域的某一边，且居中 */
function assertFits(view, r, worldW, worldH, inset) {
  const dpr = r.dpr;
  const availW = Math.max(10, r.width - (inset.left + inset.right) * dpr), availH = Math.max(10, r.height - (inset.top + inset.bottom) * dpr);
  assert.ok(worldW * view.scale <= availW + 1e-9 && worldH * view.scale <= availH + 1e-9, '不能超出可用区域');
  assert.ok(Math.abs(worldW * view.scale - availW) < 1e-9 || Math.abs(worldH * view.scale - availH) < 1e-9, '至少有一边贴满');
  near(view.ox + worldW * view.scale / 2, inset.left * dpr + availW / 2, '水平居中');
  near(view.oy + worldH * view.scale / 2, inset.top * dpr + availH / 2, '垂直居中');
}

test('computeView：缩放取宽高两条约束的较小值（高度受限），世界在可用区域里居中', () => {
  const r = { width: 1000, height: 500, dpr: 2 };
  const v = computeView(r, 32, 32);                                   // 默认 inset 16 CSS 像素
  nearAll(v, { scale: 13.625, ox: 282, oy: 32, dpr: 2, cssScale: 6.8125, cssOx: 141, cssOy: 16 });
  assertFits(v, r, 32, 32, { left: 16, right: 16, top: 16, bottom: 16 });
});

test('computeView：宽度受限时同样居中（左右贴满、上下留白均分）', () => {
  const r = { width: 400, height: 1000, dpr: 1 };
  const v = computeView(r, 32, 32);
  nearAll(v, { scale: 11.5, ox: 16, oy: 316, cssScale: 11.5, cssOx: 16, cssOy: 316 });
  assertFits(v, r, 32, 32, { left: 16, right: 16, top: 16, bottom: 16 });
});

test('computeView：非正方形世界按较短的那条边缩放', () => {
  const r = { width: 1000, height: 1000, dpr: 1 };
  const v = computeView(r, 36, 20);
  near(v.scale, Math.min(968 / 36, 968 / 20), 'scale');
  nearAll(v, { ox: 16, oy: 16 + (968 - 20 * (968 / 36)) / 2 });
  assertFits(v, r, 36, 20, { left: 16, right: 16, top: 16, bottom: 16 });
});

test('computeView：自定义 inset 按 CSS 像素 × dpr 扣除，并决定可用区域的起点', () => {
  const inset = { left: 300, right: 0, top: 0, bottom: 0 };
  const r = { width: 1300, height: 600, dpr: 1 };
  const v = computeView(r, 40, 32, inset);
  nearAll(v, { scale: 18.75, ox: 425, oy: 0 });
  assertFits(v, r, 40, 32, inset);
  // dpr = 2 时 inset 也按设备像素翻倍
  const r2 = { width: 2600, height: 1200, dpr: 2 };
  const v2 = computeView(r2, 40, 32, inset);
  nearAll(v2, { scale: 37.5, ox: 850, oy: 0, cssScale: 18.75, cssOx: 425 });
  assertFits(v2, r2, 40, 32, inset);
});

test('computeView：画布比 inset 还小时可用区域下限 10 像素，不产生负数或 NaN', () => {
  const r = { width: 20, height: 20, dpr: 1 };
  const v = computeView(r, 32, 32);
  nearAll(v, { scale: 10 / 32, ox: 16, oy: 16 });
  for (const k of ['scale', 'ox', 'oy', 'cssScale', 'cssOx', 'cssOy']) assert.ok(Number.isFinite(v[k]), `${k} 应有限`);
});

test('computeView：css 换算 = 设备像素值 ÷ dpr，dpr 原样带回', () => {
  const r = { width: 777, height: 333, dpr: 1.5 };
  const v = computeView(r, 32, 32);
  assert.equal(v.dpr, 1.5);
  near(v.cssScale * 1.5, v.scale, 'cssScale×dpr');
  near(v.cssOx * 1.5, v.ox, 'cssOx×dpr');
  near(v.cssOy * 1.5, v.oy, 'cssOy×dpr');
});

test('syncSize：尺寸 = floor(CSS 尺寸 × dpr)，结果写入 canvas 与 r；尺寸不变时返回 false 且不写', () => {
  withWindow({ devicePixelRatio: 2 }, () => {
    const canvas = fakeCanvas(300.7, 200.2);
    const r = { width: 0, height: 0, dpr: 1 };
    assert.equal(syncSize(canvas, r), true);
    assert.deepEqual([canvas.width, canvas.height], [601, 400]);
    assert.deepEqual([r.width, r.height, r.dpr], [601, 400, 2]);
    assert.equal(syncSize(canvas, r), false, '第二次：什么都没变');
    canvas.width = 12345;                                             // 若再次写入会被覆盖
    assert.equal(syncSize(canvas, r), false);
    assert.equal(canvas.width, 12345, '没有变化时不碰 canvas');
    canvas.clientWidth = 301;                                         // 301×2 = 602 → 变化
    assert.equal(syncSize(canvas, r), true);
    assert.deepEqual([canvas.width, r.width], [602, 602]);
    canvas.clientHeight = 200.2 + 0.3;                                // floor(200.5×2) = 401 → 变化
    assert.equal(syncSize(canvas, r), true);
    assert.deepEqual([canvas.height, r.height], [401, 401]);
  });
});

test('syncSize：dpr 上限 2；devicePixelRatio 缺失或为 0 时按 1；dpr 变化本身也触发重设', () => {
  withWindow({ devicePixelRatio: 3 }, () => {
    const canvas = fakeCanvas(100, 50), r = { width: 0, height: 0, dpr: 1 };
    syncSize(canvas, r);
    assert.deepEqual([canvas.width, canvas.height, r.dpr], [200, 100, 2], '3 被钳到 2');
  });
  withWindow({ devicePixelRatio: 4 }, () => {
    const canvas = fakeCanvas(100, 50), r = { width: 200, height: 100, dpr: 2 };
    assert.equal(syncSize(canvas, r), false, '4 同样钳到 2 → 与现状一致');
  });
  withWindow({}, () => {
    const canvas = fakeCanvas(100.9, 50), r = { width: 200, height: 100, dpr: 2 };
    assert.equal(syncSize(canvas, r), true, 'dpr 从 2 变成 1');
    assert.deepEqual([canvas.width, canvas.height, r.dpr], [100, 50, 1]);
  });
  withWindow({ devicePixelRatio: 0 }, () => {
    const canvas = fakeCanvas(100, 50), r = { width: 0, height: 0, dpr: 1 };
    syncSize(canvas, r);
    assert.equal(r.dpr, 1, '0 视为 1');
  });
});

test('syncSize：CSS 尺寸为 0 时至少 1 像素，不产生 0 尺寸画布', () => {
  withWindow({ devicePixelRatio: 2 }, () => {
    const canvas = fakeCanvas(0, 0), r = { width: 0, height: 0, dpr: 2 };
    assert.equal(syncSize(canvas, r), true);
    assert.deepEqual([canvas.width, canvas.height, r.width, r.height], [1, 1, 1, 1]);
  });
});
