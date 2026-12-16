// tools/diag.mjs：逐秒诊断——正常输出结构、WATCH 盯梢、策略不存在
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const run = (args, env = {}) => spawnSync(process.execPath, ['tools/diag.mjs', ...args], { encoding: 'utf8', cwd: ROOT, env: { ...process.env, ...env } });

test('diag：2 方 example 跑 3 秒不崩——打印地图、阵容、逐秒状态与结束行', () => {
  const r = run(['2', 'example', 'diag-t', '3']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^地图 \d+x\d+  seed=diag-t#1  阵容: example, example$/m);
  // ASCII 地图：行数 = 地图高度，每格是 # / x / . / 出生点数字
  const mapLines = r.stdout.split('\n').filter((l) => /^[#x.\d]+$/.test(l) && l.length > 8);
  const size = Number(r.stdout.match(/^地图 (\d+)x\d+/m)[1]);
  assert.equal(mapLines.length, size);
  assert.match(r.stdout, /^t=\d+s\n   红队\(example\) @\([\d.]+,[\d.]+\) v=[\d.]+ hp=\d+ en=\d+ s\/h=\d+\/\d+ \[.*\]\n   蓝队\(example\) @/m);
  assert.match(r.stdout, /^结束: state=(running|countdown|over) winner=(null|\d+) reason=(null|\w+) t=[\d.]+$/m);
});

test('diag：WATCH=队伍号 时每 10 帧打印该车的盯梢行，并关闭逐秒汇总', () => {
  const r = run(['2', 'example', 'diag-t', '3'], { WATCH: '0' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^  \[watch0\] pos=\([\d.]+,[\d.]+\) h=-?[\d.]+ turret=-?[\d.]+ v=-?[\d.]+ blk=[\d.]+ cmd\(t=-?[\d.]+, th=-?[\d.]+, fire=[01]\) en=\d+ s\/h=\d+\/\d+ hp=[\d.]+ lbl=.*$/m);
  assert.equal(/^t=\d+s$/m.test(r.stdout), false, 'WATCH 模式下不再打印逐秒汇总');
});

test('diag：策略不存在 → 退出码 2 并打印"找不到策略"', () => {
  const r = run(['2', 'nope-xyz']);
  assert.equal(r.status, 2);
  assert.match(r.stdout, /找不到策略 "nope-xyz"/);
});
