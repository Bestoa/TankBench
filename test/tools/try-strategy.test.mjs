// tools/try-strategy.mjs：headless 试跑一个策略——正常对局、对手抛异常（退出码 1）、自己打自己、加载失败、用法
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const run = (args) => spawnSync(process.execPath, ['tools/try-strategy.mjs', ...args], { encoding: 'utf8', cwd: ROOT, maxBuffer: 16 * 1024 * 1024 });
const ONE = ['--games', '1', '--rounds', '1', '--seed', 't'];

let dir, throwerFile;
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'tb-test-'));
  throwerFile = join(dir, 'thrower.js');
  writeFileSync(throwerFile, `export default { id: 'tb-thrower', name: '测试抛异常', create() { return { decide() { throw new Error('boom'); } }; } };`);
});
after(() => rmSync(dir, { recursive: true, force: true }));

test('try-strategy：对 example 打 1 场 1 回合 → 退出码 0，打印加载行、逐场比分、回合结果与胜场汇总', () => {
  const r = run(['example', ...ONE]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^已加载 .*strategies\/example\.js: id="example" name="中性示例"/m);
  assert.match(r.stdout, /比赛 1\/1 seed=t-0 → 比分 中性示例 \d+ : 中性示例 \d+ \| 候选(胜|平|负) \| 击杀 \d+\/\d+ \| 候选命中率 \d+%/);
  assert.match(r.stdout, /回合 1: (候选胜|对手胜|平局) \((elimination|timeout), [\d.]+s\)/);
  assert.match(r.stdout, /候选策略胜场 [01]\/1，策略异常 0 次/);
});

test('try-strategy：--vs 指定的策略每步抛异常 → 退出码 1，打印"[策略异常]"与异常次数', () => {
  const r = run(['example', '--vs', throwerFile, ...ONE]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /已加载 .*thrower\.js: id="tb-thrower" name="测试抛异常"/);
  assert.match(r.stdout, /\[策略异常\] 队伍1 tb-thrower: boom/);
  assert.match(r.stdout, /候选策略胜场 [01]\/1，策略异常 [1-9]\d* 次/);
});

test('try-strategy：--vs 同一个文件和自己打不崩（两队各自由同一模块创建）', () => {
  const r = run(['example', '--vs', 'example', ...ONE]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /比赛 1\/1 seed=t-0 → 比分 中性示例 \d+ : 中性示例 \d+ \| 候选(胜|平|负)/);
  assert.match(r.stdout, /策略异常 0 次/);
});

test('try-strategy：策略不存在 → 打印"加载/运行失败"并退出码 1', () => {
  const r = run(['nope-xyz', ...ONE]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^加载\/运行失败: 找不到策略 "nope-xyz"/);
});

test('try-strategy：缺少参数 → 打印用法，退出码 2', () => {
  const r = run([]);
  assert.equal(r.status, 2);
  assert.match(r.stdout, /^用法: node tools\/try-strategy\.mjs <策略文件或id>/);
});
