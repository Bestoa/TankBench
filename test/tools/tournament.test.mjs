import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = join(ROOT, 'tools', 'tournament.mjs');
const OFFICIALS = ['example', 'demo-attack', 'demo-defense'].map((id) => join(ROOT, 'strategies', `${id}.js`));
const ONLY = OFFICIALS.map((f) => ['--only', f]).flat();

// --only 三个官方策略：3 对 × 1 局 + 3 方混战 1 局，4 个子任务
test('tournament --json --only：1v1 排名有序、矩阵对称，混战取前 K 并给出每方的 K/D', { timeout: 60000, concurrency: 2 }, () => {   // concurrency：与下一条并行跑（互不写盘）
  const r = spawnSync(process.execPath, [SCRIPT, '--games', '1', '--seed', 't', '--jobs', '4', ...ONLY, '--json'], { encoding: 'utf8', cwd: ROOT, maxBuffer: 64 << 20 });
  assert.equal(r.status, 0, r.stderr.slice(-400));
  const out = JSON.parse(r.stdout);
  assert.equal(out.games, 1);
  assert.equal(out.seed, 't');
  const ids = out.strategies.map((s) => s.id);
  assert.deepEqual(ids, ['example', 'demo-attack', 'demo-defense'], '--only 不自动发现，按命令行顺序');
  assert.ok(out.strategies.every((s) => typeof s.file === 'string' && typeof s.label === 'string'));
  // 1v1：每个策略一行，按平均胜率降序；矩阵对角为 null、两侧对称（胜率之和为 1，平局记半胜）
  const n = out.strategies.length;
  assert.equal(out.duel.rows.length, n);
  for (let i = 1; i < n; i++) assert.ok(out.duel.rows[i - 1].avgWinRate >= out.duel.rows[i].avgWinRate, '按平均胜率降序');
  for (let i = 0; i < n; i++) {
    assert.equal(out.duel.winRate[i][i], null);
    for (let j = 0; j < n; j++) if (i !== j) {
      assert.ok(Math.abs(out.duel.winRate[i][j] + out.duel.winRate[j][i] - 1) < 1e-9, `胜率矩阵应对称：[${i}][${j}]`);
      const a = out.duel.wdl[i][j], b = out.duel.wdl[j][i];
      assert.deepEqual([a[0], a[2]], [b[2], b[0]], 'W-D-L 镜像一致');
    }
  }
  for (const row of out.duel.rows) for (const k of ['wins', 'draws', 'losses', 'kills', 'deaths', 'timeouts', 'exceptions']) assert.equal(typeof row[k], 'number', `duel.rows.${k}`);
  assert.equal(out.duel.rows.reduce((x, r) => x + r.exceptions, 0), 0, '官方与第三方策略都不应有异常');
  // 混战：前 4 名，每方都有 K/D 数据
  assert.equal(out.melee.picked.length, n, '策略不足 4 个时全部进混战（3 方）');
  assert.deepEqual(out.melee.picked, out.duel.rows.slice(0, n).map((r) => out.strategies[r.index].label), '混战阵容 = 1v1 排名靠前者');
  assert.equal(out.melee.rows.length, n);
  for (const row of out.melee.rows) {
    for (const k of ['wins', 'draws', 'losses', 'top2', 'rankSum', 'survived', 'kills', 'deaths', 'shots', 'hits', 'timeouts', 'rounds']) assert.equal(typeof row[k], 'number', `melee.rows.${k}`);
    assert.equal(row.rounds, 3 * 1, '每局 3 回合');
    assert.ok(row.avgRank >= 1 && row.avgRank <= n);
  }
  assert.equal(out.melee.rows.reduce((x, r) => x + r.rounds, 0), 3 * n, 'n 方 × 1 局 × 3 回合');
  assert.equal(out.melee.rows.reduce((x, r) => x + r.kills, 0), out.melee.rows.reduce((x, r) => x + r.deaths, 0), '总击杀 = 总阵亡（锁圈淘汰两者都不计）');
});

test('tournament 人类模式：两阶段表头与 K/D 列；非终端下不刷进度', { timeout: 60000, concurrency: 2 }, () => {
  const r = spawnSync(process.execPath, [SCRIPT, '--games', '1', '--seed', 't', '--jobs', '4', ...ONLY], { encoding: 'utf8', cwd: ROOT, maxBuffer: 64 << 20 });
  assert.equal(r.status, 0, r.stderr.slice(-400));
  for (const s of ['锦标赛', '阶段 1：1v1 循环赛', '两两胜率', '排名（平均胜率）', 'K/D', '阶段 2：3 方混战', '夺冠', '命中率', '→ 混战']) assert.ok(r.stdout.includes(s), `输出应包含 ${s}`);
  assert.ok(!/\r/.test(r.stdout), '非终端下不打印进度回车');
});

test('tournament：找不到的策略文件、--only 不足 3 个 → 退出码 2 并提示用法', () => {
  const r = spawnSync(process.execPath, [SCRIPT, '--json', join(ROOT, 'no-such-strategy.js')], { encoding: 'utf8', cwd: ROOT });
  assert.equal(r.status, 2);
  assert.ok(r.stdout.includes('用法'));
  const r2 = spawnSync(process.execPath, [SCRIPT, '--only', OFFICIALS[0], OFFICIALS[1]], { encoding: 'utf8', cwd: ROOT });
  assert.equal(r2.status, 2);
  assert.ok(r2.stdout.includes('至少需要 3 个'));
});

test('tournament：默认自动发现包含官方三策略与 third-party/ 里的策略（只验证清单，不跑对局）', () => {
  const src = readFileSync(SCRIPT, 'utf8');
  assert.match(src, /addDir\('strategies'\); addDir\('third-party'\)/);
});
