// strategy-kit/lib/args.mjs：命令行解析（纯函数）。
// 独立运行：node --test test/kit/args.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, parseVs } from '../../strategy-kit/lib/args.mjs';

test('parseArgs：带值选项取到它的值，位置参数照常收集', () => {
  const r = parseArgs(['a.js', '--games', '10', '--seed', 'dev', 'b.js'], { value: ['games', 'seed'], bool: ['json'] });
  assert.deepEqual(r.opts, { games: '10', seed: 'dev' });
  assert.deepEqual(r.files, ['a.js', 'b.js']);
});

test('parseArgs：开关不吞后面的位置参数（--duel a.js b.js 回归）', () => {
  // 修复前：--duel 把 a.js 当成自己的值，files 只剩 b.js → rank.mjs --duel 直接打印用法
  const r = parseArgs(['--duel', 'a.js', 'b.js'], { value: ['games'], bool: ['duel'] });
  assert.equal(r.opts.duel, true);
  assert.deepEqual(r.files, ['a.js', 'b.js']);
  // 开关出现在位置参数之前也不影响
  const r2 = parseArgs(['--json', '--quick', 'x.js'], { value: [], bool: ['json', 'quick'] });
  assert.deepEqual(r2, { opts: { json: true, quick: true }, files: ['x.js'] });
});

test('parseArgs：带值选项后面紧跟 -- 时视为开关，不吞选项名', () => {
  const r = parseArgs(['--vs', '--json', 'a.js'], { value: ['vs'], bool: ['json'] });
  assert.equal(r.opts.vs, true);
  assert.equal(r.opts.json, true);
  assert.deepEqual(r.files, ['a.js']);
  // 末尾的带值选项没有值 → 也是开关
  const r2 = parseArgs(['a.js', '--seed'], { value: ['seed'], bool: [] });
  assert.deepEqual(r2, { opts: { seed: true }, files: ['a.js'] });
});

test('parseArgs：未声明的选项按开关处理，不吞后面的 token', () => {
  const r = parseArgs(['--bogus', 'x.js'], { value: [], bool: [] });
  assert.deepEqual(r, { opts: { bogus: true }, files: ['x.js'] });
  // 未声明选项后面是个带值选项：后者照常取值
  const r2 = parseArgs(['--worker', '--name', 'n', '--variant', '{}'], { value: ['name', 'variant'], bool: [] });
  assert.deepEqual(r2.opts, { worker: true, name: 'n', variant: '{}' });
  assert.deepEqual(r2.files, []);
});

test('parseArgs：--vs a,b 的值原样保留（逗号分隔在这里不拆）', () => {
  const r = parseArgs(['a.js', '--vs', 'demo-attack,kit-verify'], { value: ['vs'], bool: [] });
  assert.equal(r.opts.vs, 'demo-attack,kit-verify');
  assert.deepEqual(r.files, ['a.js']);
});

test('parseArgs：空数组 → 空结果', () => {
  assert.deepEqual(parseArgs([]), { opts: {}, files: [] });
  assert.deepEqual(parseArgs([], { value: ['x'], bool: ['y'] }), { opts: {}, files: [] });
});

test('parseVs：null / undefined / false → null', () => {
  for (const v of [null, undefined, false]) assert.equal(parseVs(v), null, String(v));
});

test('parseVs：按逗号拆分并 trim', () => {
  assert.deepEqual(parseVs('a,b'), ['a', 'b']);
  assert.deepEqual(parseVs(' demo-attack , kit-verify ,example '), ['demo-attack', 'kit-verify', 'example']);
  assert.deepEqual(parseVs('single'), ['single']);
});

test('parseVs：空串、空白、只有逗号 → null', () => {
  for (const v of ['', '   ', ',', ' , , ']) assert.equal(parseVs(v), null, JSON.stringify(v));
});

test('parseVs：非字符串先转成字符串再拆', () => {
  assert.deepEqual(parseVs(true), ['true']);
  assert.deepEqual(parseVs(3), ['3']);
  assert.deepEqual(parseVs(['a,b']), ['a', 'b']);   // 数组 → String(["a,b"]) = "a,b" → 再拆
});
