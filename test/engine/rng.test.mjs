import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hashString, mulberry32, Rng } from '../../src/engine/rng.js';

test('rng：hashString 确定且区分字符串', () => {
  assert.equal(hashString('abc'), hashString('abc'));
  assert.notEqual(hashString('abc'), hashString('abd'));
  assert.notEqual(hashString(''), hashString('a'));
  for (const s of ['', 'seed-1', '坦克', 'x'.repeat(1000)]) {
    const h = hashString(s);
    assert.ok(Number.isInteger(h) && h >= 0 && h <= 0xffffffff, `hashString(${JSON.stringify(s.slice(0, 8))}) 应是 uint32`);
  }
});

test('rng：mulberry32 确定且落在 [0, 1)', () => {
  const a = mulberry32(42), b = mulberry32(42), c = mulberry32(43);
  const sa = Array.from({ length: 200 }, a);
  const sb = Array.from({ length: 200 }, b);
  const sc = Array.from({ length: 200 }, c);
  assert.deepEqual(sa, sb);
  assert.notDeepEqual(sa, sc);
  for (const v of sa) assert.ok(v >= 0 && v < 1);
  // 不是常数序列，也不是单调的
  assert.ok(new Set(sa).size > 190);
  assert.ok(sa.some((v, i) => i && v < sa[i - 1]));
  // 数值超出 32 位时按 >>> 0 截断：等价于低 32 位
  assert.equal(mulberry32(2 ** 32 + 7)(), mulberry32(7)());
});

test('rng：同种子序列相同、不同种子不同；字符串与数字种子都能用', () => {
  const r1 = new Rng('seed-a'), r2 = new Rng('seed-a'), r3 = new Rng('seed-b'), r4 = new Rng(123);
  const seq = (r) => Array.from({ length: 50 }, () => r.next());
  assert.deepEqual(seq(r1), seq(r2));
  assert.notDeepEqual(seq(r1), seq(r3));
  assert.equal(typeof r4.next(), 'number');
  assert.deepEqual(seq(new Rng(123)), seq(new Rng(123)));
});

test('rng：float / int / pick / chance / sign 的取值范围', () => {
  const r = new Rng('range');
  for (let i = 0; i < 1000; i++) {
    const f = r.float(2, 5);
    assert.ok(f >= 2 && f < 5, `float(2,5) = ${f}`);
    const n = r.int(3, 6);
    assert.ok(Number.isInteger(n) && n >= 3 && n <= 6, `int(3,6) = ${n}`);
    const p = r.pick(['a', 'b', 'c']);
    assert.ok(['a', 'b', 'c'].includes(p));
    assert.ok([-1, 1].includes(r.sign()));
  }
  // int 闭区间：两端都能取到
  const seen = new Set();
  const r2 = new Rng('ends');
  for (let i = 0; i < 2000; i++) seen.add(r2.int(3, 6));
  assert.deepEqual([...seen].sort(), [3, 4, 5, 6]);
  // 默认参数 float() ∈ [0,1)；int(a,a) = a
  const d = new Rng('default').float();
  assert.ok(d >= 0 && d < 1);
  assert.equal(new Rng('x').int(4, 4), 4);
});

test('rng：chance 的边界', () => {
  const r = new Rng('chance');
  assert.equal(r.chance(0), false);
  assert.equal(r.chance(1), true);
  assert.equal(r.chance(-1), false);
  // p = 0.5 长期约一半
  const r2 = new Rng('half');
  let hits = 0;
  for (let i = 0; i < 4000; i++) if (r2.chance(0.5)) hits++;
  assert.ok(Math.abs(hits - 2000) < 120, `chance(0.5) 命中 ${hits}/4000`);
});

test('rng：sign 两取值都会出现', () => {
  const r = new Rng('sign');
  const seen = new Set();
  for (let i = 0; i < 200; i++) seen.add(r.sign());
  assert.deepEqual([...seen].sort(), [-1, 1]);
});
