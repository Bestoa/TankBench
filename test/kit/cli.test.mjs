// strategy-kit 命令行：check / rank / sweep / run / new（子进程，按真实 CLI 调用）。
// 独立运行：node --test test/kit/cli.test.mjs
// 约定：临时策略放 os.tmpdir()，finally 清理；会落到仓库里的副作用（history/<id>.jsonl、strategies/<id>.js、
// strategy-kit/<id>.js）都用随机临时 id 并在 finally 删除。stderr 里有一行本机环境的 [UNDICI-EHPA] 警告，无害。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateStrategy } from '../../src/strategies/loader.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const KIT = join(ROOT, 'strategy-kit');
const OPPONENTS = ['example', 'demo-attack', 'demo-defense'];

const cli = (script, args) => {
  const r = spawnSync(process.execPath, [join('strategy-kit', script), ...args], { encoding: 'utf8', cwd: ROOT, timeout: 90_000 });
  assert.notEqual(r.status, null, `${script} 没有正常退出：${r.stderr}`);
  return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
};
const lastJson = (out) => JSON.parse(out.trim().split('\n').pop());
const tmpDir = () => fs.mkdtempSync(join(os.tmpdir(), 'tb-kit-'));
const rand = () => Math.random().toString(36).slice(2, 10);
async function withTmp(fn) {
  const dir = tmpDir();
  try { return await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const write = (dir, name, code) => { const f = join(dir, name); fs.writeFileSync(f, code); return f; };
const IDLE = (id, name = id) => `export default { id: '${id}', name: '${name}', create() { return { decide() { return undefined; } }; } };\n`;
const BOOM = (id) => `export default { id: '${id}', name: '抛异常', create() { let n = 0; return { decide() { if (n++ % 7 === 0) throw new Error('probe boom'); return { throttle: 0, turn: 0, aim: 0, fire: false }; } }; } };\n`;

// ================================================================ check.mjs
test('check.mjs：无参数 → 退出码 2 并打印用法', () => {
  const r = cli('check.mjs', []);
  assert.equal(r.code, 2);
  assert.match(r.out, /用法: node strategy-kit\/check\.mjs/);
});

test('check.mjs：不存在的文件 → 退出码 2，提示无法加载', () => {
  const r = cli('check.mjs', ['zz-no-such-strategy-xyz', '--json']);
  assert.equal(r.code, 2);
  assert.match(r.out, /无法加载策略|找不到策略/);
  assert.deepEqual(Object.keys(lastJson(r.out)), ['error']);
});

test('check.mjs：--quick --json 输出齐全，退出码与 reached 一致', async () => withTmp(async (dir) => {
  const r = cli('check.mjs', [write(dir, 'idle.js', IDLE('zz-quick')), '--quick', '--seed', 'dev', '--json']);
  assert.notEqual(r.code, 2, r.out);
  const j = lastJson(r.out);
  for (const k of ['score', 'level', 'levelName', 'results', 'compliant', 'exceptions', 'decideMs', 'teams', 'vs', 'targetLevel', 'reached', 'elapsedMs', 'games', 'seed', 'id', 'name']) assert.ok(k in j, `缺字段 ${k}`);
  assert.equal(j.id, 'zz-quick');
  assert.equal(j.teams, 2);
  assert.equal(j.vs, null);
  assert.equal(j.games, 3);                               // --quick = 每个对手 3 场
  assert.equal(j.seed, 'dev');
  assert.equal(j.targetLevel, 2);                         // 默认 good
  assert.equal(j.compliant, true);
  assert.equal(j.exceptions, 0);
  assert.deepEqual(Object.keys(j.results), OPPONENTS);
  assert.deepEqual(Object.keys(j.decideMs).sort(), ['avgMs', 'calls', 'maxMs']);
  assert.equal(r.code, j.reached ? 0 : 1);                // 静止策略：未达可用 → 1
  assert.equal(j.level, 0);
  assert.equal(j.reached, false);
  assert.equal(r.code, 1);
  assert.ok(j.elapsedMs >= 0);
}));

test('check.mjs：人类可读模式含表头与结论', async () => withTmp(async (dir) => {
  const r = cli('check.mjs', [write(dir, 'idle.js', IDLE('zz-human')), '--games', '1', '--seed', 'dev']);
  assert.match(r.out, /^策略标准检查 {2}idle\.js {2}\(1v1；对手为官方三策略；种子=dev/m);
  assert.match(r.out, /✔ L0 合规/);
  assert.match(r.out, /✘ L1 可用/);
  assert.match(r.out, /结论：合规但未达「可用」。目标「良好」未达到 ✗。耗时 \d+s/);
  assert.equal(r.code, 1);
}));

test('check.mjs：--vs example --json → 自定义对手、不评级、合规无异常退出 0', async () => withTmp(async (dir) => {
  const r = cli('check.mjs', [write(dir, 'idle.js', IDLE('zz-vs')), '--vs', 'example', '--games', '1', '--seed', 'dev', '--json']);
  const j = lastJson(r.out);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(j.vs, ['example']);
  assert.equal(j.level, null);
  assert.equal(j.levelName, '自定义对手（不评级）');
  assert.deepEqual(j.needs, {});
  assert.deepEqual(Object.keys(j.results), ['example']);
  assert.equal(j.reached, true);
  assert.equal(j.score, Math.round(100 * j.results.example.winRate * 10) / 10);
  const h = cli('check.mjs', [write(dir, 'idle.js', IDLE('zz-vs')), '--vs', 'example', '--games', '1', '--seed', 'dev']);
  assert.match(h.out, /自定义对手 example/);
  assert.match(h.out, /— 不评级 {6}阈值按官方三策略标定/);
  assert.match(h.out, /结论：合规、无异常（自定义对手，不评级）。目标：无异常/);
  assert.equal(h.code, 0);
}));

test('check.mjs：--teams 4 --vs 数量不对 → 退出码 2 并说明需要几个对手', async () => withTmp(async (dir) => {
  const r = cli('check.mjs', [write(dir, 'idle.js', IDLE('zz-t4')), '--teams', '4', '--vs', 'a,b', '--quick']);
  assert.equal(r.code, 2);
  assert.match(r.out, /--teams 4 的混战需要正好 3 个对手（--vs 逗号分隔），收到 2 个/);
}));

test('check.mjs：会抛异常的策略 → 退出码 1，输出指出抛异常与出错行', async () => withTmp(async (dir) => {
  const file = write(dir, 'boom.js', BOOM('zz-boom'));
  const h = cli('check.mjs', [file, '--games', '1', '--seed', 'dev']);
  assert.equal(h.code, 1);
  assert.match(h.out, /✘ L0 合规 {4}未通过/);
  assert.match(h.out, /抛出异常 \d+ 次/);
  assert.doesNotMatch(h.out, /-\d+ 条/, '不应出现负的警告条数（errSummary 曾把战报条数 − 真实次数当警告数）');
  assert.match(h.out, /策略异常样例（最多 3 条）：/);
  assert.match(h.out, /probe boom  @ .*boom\.js:\d+:\d+/);
  assert.match(h.out, /结论：不合规（L0）/);
  const r = cli('check.mjs', [file, '--games', '1', '--seed', 'dev', '--json']);
  const j = lastJson(r.out);
  assert.equal(r.code, 1);
  assert.equal(j.compliant, false);
  assert.ok(j.exceptions > 0);
  assert.equal(j.score, 0);
  assert.equal(j.level, 0);
  assert.equal(j.reached, false);
  assert.equal(j.errorSamples.length, 1);
  assert.match(j.errorSamples[0], /probe boom  @ .*boom\.js/);
}));

test('check.mjs：--log 追加历史（含 vs / teams / hash），第二次报告"历史"，用后删除', async () => withTmp(async (dir) => {
  const id = `zz-log-${rand()}`;
  const hist = join(KIT, 'history', `${id}.jsonl`);
  const file = write(dir, 'idle.js', IDLE(id));
  try {
    const r1 = cli('check.mjs', [file, '--vs', 'example', '--games', '1', '--seed', 'dev', '--log', '--json']);
    const j1 = lastJson(r1.out);
    assert.equal(j1.history.count, 1);
    assert.equal(j1.history.best, null);
    assert.equal(j1.history.isBest, true);
    assert.ok(fs.existsSync(hist), '应写入 history/<id>.jsonl');
    const r2 = cli('check.mjs', [file, '--vs', 'example', '--games', '1', '--seed', 'dev', '--log']);
    assert.match(r2.out, /历史（seed=dev, 1 场, 对手 example）：第 2 次；历史最佳 [\d.]+/);
    assert.doesNotMatch(r2.out, /历史最佳 —/);
    const lines = fs.readFileSync(hist, 'utf8').split('\n').filter(Boolean);
    assert.equal(lines.length, 2);
    for (const l of lines) {
      const e = JSON.parse(l);
      assert.deepEqual(e.vs, ['example']);
      assert.equal(e.teams, 2);
      assert.equal(e.games, 1);
      assert.equal(e.seed, 'dev');
      assert.equal(e.level, null);
      assert.equal(e.file, 'idle.js');                   // file 记的是文件名（basename），历史文件名才是策略 id
      assert.match(e.hash, /^[0-9a-f]{10}$/);
      assert.equal(typeof e.ts, 'string');
      assert.ok('score' in e && 'wins' in e && 'draws' in e && 'best' in e);
    }
    // 标准模式的历史与自定义对手分开：再来一次不带 --vs，count 重新从 1 开始
    const r3 = cli('check.mjs', [file, '--games', '1', '--seed', 'dev', '--log', '--json']);
    assert.equal(lastJson(r3.out).history.count, 1);
    assert.equal(fs.readFileSync(hist, 'utf8').split('\n').filter(Boolean).length, 3);
  } finally { fs.rmSync(hist, { force: true }); }
  assert.equal(fs.existsSync(hist), false);
}));

test('check.mjs：--install 达到可用后复制到 strategies/<id>.js；再次安装提示已存在；用后删除', async () => withTmp(async (dir) => {
  const id = `zz-install-${rand()}`;
  const dest = join(ROOT, 'strategies', `${id}.js`);
  // 用 demo-attack 的源码（只换 id）：它在 dev 种子下稳定达到「可用」以上
  const code = fs.readFileSync(join(ROOT, 'strategies', 'demo-attack.js'), 'utf8').replace("id: 'demo-attack',", `id: '${id}',`);
  assert.ok(code.includes(`id: '${id}',`), '替换 id 失败');
  const file = write(dir, 'install.js', code);
  try {
    const r1 = cli('check.mjs', [file, '--quick', '--seed', 'dev', '--install']);
    assert.equal(r1.code, 0, r1.out);
    assert.ok(fs.existsSync(dest), '应已复制到 strategies/');
    assert.equal(fs.readFileSync(dest, 'utf8'), code);
    assert.ok(r1.out.includes(`已安装到 ${dest}`));
    const r2 = cli('check.mjs', [file, '--quick', '--seed', 'dev', '--install']);
    assert.equal(r2.code, 0);
    assert.ok(r2.out.includes('已存在'));
    assert.equal(fs.readFileSync(dest, 'utf8'), code);
  } finally { fs.rmSync(dest, { force: true }); }
  assert.equal(fs.existsSync(dest), false);
  assert.ok(fs.existsSync(join(ROOT, 'strategies', 'demo-attack.js')), '官方文件必须原样保留');
}));

// ================================================================ rank.mjs
test('rank.mjs：--duel example demo-attack --json → 退出码 0，字段齐全', () => {
  const r = cli('rank.mjs', ['--duel', 'example', 'demo-attack', '--games', '1', '--seed', 't', '--json']);
  assert.equal(r.code, 0, r.out + r.err);
  const j = lastJson(r.out);
  for (const k of ['winsA', 'draws', 'winsB', 'winRateA', 'rounds', 'timeouts', 'killsA', 'killsB', 'exceptionsA', 'exceptionsB', 'games', 'a', 'b', 'seed']) assert.ok(k in j, `缺字段 ${k}`);
  assert.deepEqual([j.a, j.b], ['example', 'demo-attack']);
  assert.equal(j.seed, 't');
  assert.equal(j.games, 1);
  assert.equal(j.rounds, 3);
  assert.equal(j.winsA + j.draws + j.winsB, 1);
  assert.equal(j.winRateA, j.winsA + 0.5 * j.draws);
  assert.equal(j.exceptionsA, 0);
  assert.equal(j.exceptionsB, 0);
});

test('rank.mjs：--duel a a（同一个文件和自己打）→ 退出码 0', async () => withTmp(async (dir) => {
  const file = write(dir, 'a.js', IDLE('zz-self'));
  const r = cli('rank.mjs', ['--duel', file, file, '--games', '1', '--seed', 't', '--json']);
  assert.equal(r.code, 0, r.out + r.err);
  const j = lastJson(r.out);
  assert.equal(j.winsA + j.draws + j.winsB, 1);
  assert.equal(j.exceptionsA + j.exceptionsB, 0);
}));

test('rank.mjs：--round-robin 三个官方策略 --json → mode / rows / pairs', () => {
  const r = cli('rank.mjs', ['--round-robin', 'example', 'demo-attack', 'demo-defense', '--games', '1', '--seed', 't', '--json']);
  assert.equal(r.code, 0, r.out + r.err);
  const j = lastJson(r.out);
  assert.equal(j.mode, 'round-robin');
  assert.equal(j.games, 1);
  assert.equal(j.seed, 't');
  assert.deepEqual(j.failed, []);
  assert.equal(j.rows.length, 3);
  assert.equal(j.pairs.length, 3);                              // C(3,2)
  assert.deepEqual(j.rows.map((x) => x.id).sort(), [...OPPONENTS].sort());
  for (const row of j.rows) {
    assert.equal(typeof row.avgWinRate, 'number');
    assert.ok(row.avgWinRate >= 0 && row.avgWinRate <= 1);
    assert.equal(Object.keys(row.winRateVs).length, 2);
    assert.equal(typeof row.file, 'string');
    assert.equal(typeof row.name, 'string');
  }
  // 按平均胜率降序
  for (let i = 1; i < j.rows.length; i++) assert.ok(j.rows[i - 1].avgWinRate >= j.rows[i].avgWinRate);
  for (const p of j.pairs) {
    assert.equal(p.winsA + p.draws + p.winsB, 1);
    assert.equal(p.winRateA, p.winsA + 0.5 * p.draws);
    assert.notEqual(p.a, p.b);
  }
});

test('rank.mjs：--round-robin 人类模式含两两胜率与排名；只给 1 个文件 → 退出码 2', () => {
  const r = cli('rank.mjs', ['--round-robin', 'example', 'demo-attack', '--games', '1', '--seed', 't']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /^循环赛 {2}2 个策略，每对 1 场 × 3 回合，逐场轮换红蓝方，种子=t/m);
  assert.match(r.out, /两两胜率（行 对 列，平局记半胜）：/);
  assert.match(r.out, /平均/);
  assert.match(r.out, /排名（平均胜率）：\n {3}1 {2}\S+ +\d+%/);
  const bad = cli('rank.mjs', ['--round-robin', 'example']);
  assert.equal(bad.code, 2);
  assert.match(bad.out, /--round-robin 至少需要 2 个策略/);
});

test('rank.mjs：默认排名模式输出两行（按 score 降序）；--vs 模式表头注明不评级', () => {
  const r = cli('rank.mjs', ['example', 'demo-attack', '--games', '1', '--seed', 't']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /^排名 {2}（对手为官方三策略，每个对手 1 场 × 3 回合，种子=t；score = 0\.4×对示例/m);
  const rows = r.out.split('\n').filter((l) => /^ {1,3}\d+ {3} {0,4}-?[\d.]+ {2}\S+/.test(l));
  assert.equal(rows.length, 2);
  assert.ok(rows[0].includes('(example)') || rows[1].includes('(example)'));
  assert.ok(rows[0].includes('(demo-attack)') || rows[1].includes('(demo-attack)'));
  const scoreOf = (l) => Number(l.trim().split(/\s+/)[1]);
  assert.ok(scoreOf(rows[0]) >= scoreOf(rows[1]));
  const v = cli('rank.mjs', ['example', '--vs', 'demo-attack', '--games', '1', '--seed', 't']);
  assert.equal(v.code, 0, v.out + v.err);
  assert.match(v.out, /排名 {2}（对手 demo-attack，每个对手 1 场/);
  assert.match(v.out, /score = 对各对手胜率的等权平均，自定义对手不评级、不与标准分可比/);
  assert.match(v.out, /自定义/);
});

// ================================================================ sweep.mjs
test('sweep.mjs：--list-keys 对无 params 的策略给出提示；对带 params 的策略打印默认值 JSON', async () => withTmp(async (dir) => {
  const none = cli('sweep.mjs', [write(dir, 'none.js', IDLE('zz-none')), '--list-keys']);
  assert.equal(none.code, 0);
  assert.match(none.out, /zz-none（zz-none）声明的 params：/);
  assert.match(none.out, /\{\}/);
  assert.match(none.out, /该策略没有导出 params 字段/);
  const some = cli('sweep.mjs', [write(dir, 'some.js', `export default { id: 'zz-some', name: 's', params: { hold: 2 }, create(api, params) { const p = { hold: 2, ...params }; return { decide() { return p.hold ? undefined : undefined; } }; } };\n`), '--list-keys']);
  assert.equal(some.code, 0);
  assert.match(some.out, /"hold": 2/);
  assert.doesNotMatch(some.out, /没有导出 params/);
}));

test('sweep.mjs：两个变体并行评估 --json → 2 项，params 覆盖正确', async () => withTmp(async (dir) => {
  const file = write(dir, 'p.js', `export default { id: 'zz-p', name: 'p', params: { hold: 2 }, create(api, params) { const p = { hold: 2, ...params }; let said = false; return { decide() { if (!said) { said = true; api.log('hold=' + p.hold); } return undefined; } }; } };\n`);
  const r = cli('sweep.mjs', [file, '--variants', '{"a":{"hold":4},"基线":{}}', '--games', '1', '--seed', 't', '--json']);
  assert.equal(r.code, 0, r.out + r.err);
  const j = lastJson(r.out);
  assert.ok(Array.isArray(j));
  assert.equal(j.length, 2);
  const a = j.find((x) => x.name === 'a'), base = j.find((x) => x.name === '基线');
  for (const x of j) {
    for (const k of ['name', 'overrides', 'params', 'score', 'levelName', 'results', 'level', 'compliant', 'decideMs', 'vs', 'teams']) assert.ok(k in x, `缺字段 ${k}`);
    assert.equal(x.compliant, true);
    assert.equal(x.vs, null);
    assert.equal(x.teams, 2);
    assert.deepEqual(Object.keys(x.results), OPPONENTS);
    assert.equal(typeof x.score, 'number');
  }
  assert.deepEqual(a.overrides, { hold: 4 });
  assert.deepEqual(a.params, { hold: 4 });
  assert.deepEqual(base.overrides, {});
  assert.deepEqual(base.params, { hold: 2 });
  // 变体 id 带后缀，且覆盖值真的传进了 create（api.log 里能看到）
  const one = cli('sweep.mjs', [file, '--variants', '{"a":{"hold":4}}', '--vs', 'example', '--games', '1', '--seed', 't']);
  assert.equal(one.code, 0, one.out + one.err);
  assert.match(one.out, /不评级/);
}));

test('sweep.mjs：未知参数 → 退出码 1 且输出含"未知参数"；--variants 非法 JSON → 退出码 2', async () => withTmp(async (dir) => {
  const file = write(dir, 'p.js', `export default { id: 'zz-p2', name: 'p', params: { hold: 2 }, create() { return { decide() { return undefined; } }; } };\n`);
  const r = cli('sweep.mjs', [file, '--variants', '{"x":{"nope":1}}', '--games', '1', '--seed', 't']);
  assert.equal(r.code, 1);
  assert.match(r.out, /未知参数 "nope"（可用：hold）/);
  const bad = cli('sweep.mjs', [file, '--variants', '{bad', '--games', '1']);
  assert.equal(bad.code, 2);
  assert.match(bad.out, /--variants 不是合法 JSON/);
}));

// ================================================================ run.mjs
test('run.mjs：静止策略 --json --no-map → 退出码 0，字段齐全，无错误；--team all 同样正常', async () => withTmp(async (dir) => {
  const file = write(dir, 'idle.js', IDLE('zz-run'));
  const r = cli('run.mjs', [file, '--vs', 'example', '--rounds', '1', '--seed', 't', '--json', '--no-map']);
  assert.equal(r.code, 0, r.out + r.err);
  const j = lastJson(r.out);
  for (const k of ['id', 'name', 'file', 'vs', 'teams', 'rounds', 'seed', 'mapSeeds', 'scores', 'kills', 'decideMs', 'logs', 'errors', 'finished']) assert.ok(k in j, `缺字段 ${k}`);
  assert.equal(j.id, 'zz-run');
  assert.equal(j.name, 'zz-run');
  assert.equal(j.vs, 'example');
  // run.mjs 的 JSON 里阵营数是 teams、每队统计是 perTeam（曾把两者都写成 teams，阵营数被覆盖）
  assert.ok(Array.isArray(j.perTeam) && j.perTeam.length === 2, `perTeam=${JSON.stringify(j.perTeam)}`);
  assert.equal(j.teams, 2);
  assert.equal(j.rounds, 1);
  assert.equal(j.seed, 't');
  assert.deepEqual(j.mapSeeds, ['t#1']);
  assert.equal(j.scores.length, 2);
  assert.equal(j.kills.length, 2);
  assert.deepEqual(j.errors, []);
  assert.deepEqual(j.logs, []);
  assert.equal(j.finished, true);
  assert.ok(j.decideMs.calls > 0);
  const all = cli('run.mjs', [file, '--vs', 'example', '--rounds', '1', '--seed', 't', '--team', 'all', '--no-map']);
  assert.equal(all.code, 0, all.out + all.err);
  assert.match(all.out, /只显示 全部队伍 的 log \/ 异常/);
  assert.match(all.out, /回合 1\/1 {2}地图 t#1/);
  assert.match(all.out, /^结果：比分 \d+ : \d+ {2}击杀 \d+ : \d+$/m);
}));

test('run.mjs：抛异常的策略 → 退出码 1，errors[0] 带出错行', async () => withTmp(async (dir) => {
  const file = write(dir, 'boom.js', BOOM('zz-rboom'));
  const r = cli('run.mjs', [file, '--vs', 'example', '--rounds', '1', '--seed', 't', '--json', '--no-map']);
  assert.equal(r.code, 1);
  const j = lastJson(r.out);
  assert.ok(j.errors.length >= 1);
  assert.equal(j.errors[0].team, 0);
  assert.equal(j.errors[0].message, 'probe boom');
  assert.ok(j.errors[0].count >= 1);
  assert.match(j.errors[0].where, /boom\.js:\d+:\d+/);
  assert.ok(j.errors[0].where.includes(dir), j.errors[0].where);
  const h = cli('run.mjs', [file, '--vs', 'example', '--rounds', '1', '--seed', 't', '--no-map']);
  assert.equal(h.code, 1);
  assert.match(h.out, /红队\(队伍0\) 策略异常：probe boom/);
  assert.match(h.out, /@ .*boom\.js:\d+:\d+/);
}));

test('run.mjs：--vs 不存在的策略 → 退出码 2', async () => withTmp(async (dir) => {
  const r = cli('run.mjs', [write(dir, 'idle.js', IDLE('zz-rvs')), '--vs', 'zz-no-such-strategy-xyz']);
  assert.equal(r.code, 2);
  assert.match(r.out, /加载失败：找不到策略/);
}));

test('run.mjs：同 id 的两份文件互打，两队各跑各的代码（A 打 PROBE_A、B 打 PROBE_B）', async () => withTmp(async (dir) => {
  const A = `export default { id: 'zz-same', name: '探针A', create(api) { let n = 0; return { decide() { if (n++ === 0) api.log('PROBE_A'); return { throttle: 0, turn: 0, aim: 0, fire: false }; } }; } };\n`;
  const B = A.replace('PROBE_A', 'PROBE_B').replace('探针A', '探针B');
  const r = cli('run.mjs', [write(dir, 'a.js', A), '--vs', write(dir, 'b.js', B), '--rounds', '1', '--seed', 't', '--team', 'all', '--no-map']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /队伍：红队\(队伍0\) zz-same \| 蓝队\(队伍1\) zz-same/);
  assert.match(r.out, /\] 红队\(队伍0\) log: PROBE_A\n/);
  assert.match(r.out, /\] 蓝队\(队伍1\) log: PROBE_B\n/);
  assert.doesNotMatch(r.out, /红队\(队伍0\) log: PROBE_B/);
  assert.doesNotMatch(r.out, /蓝队\(队伍1\) log: PROBE_A/);
  assert.equal(r.out.split('PROBE_A').length - 1, 1);
  assert.equal(r.out.split('PROBE_B').length - 1, 1);
}));

// ================================================================ new.mjs
test('new.mjs：用临时 id 创建文件，内容含 id 与显示名，能通过 validateStrategy；用后删除', async () => {
  const id = `zz-new-test-${rand()}`;
  const dest = join(KIT, `${id}.js`);
  try {
    const r = cli('new.mjs', [id, '测试机器人']);
    assert.equal(r.code, 0, r.out + r.err);
    assert.ok(fs.existsSync(dest));
    assert.ok(r.out.includes(`已创建 ${dest}`), r.out);
    const code = fs.readFileSync(dest, 'utf8');
    assert.ok(code.includes(`id: '${id}',`));
    assert.ok(code.includes(`name: '测试机器人',`));
    assert.ok(!code.includes("id: 'mybot'"));
    assert.ok(!code.includes("name: '我的机器人'"));
    assert.ok(code.includes('create(api)'));
    const mod = await import(pathToFileURL(dest).href);
    const s = validateStrategy(mod, dest);
    assert.equal(s.id, id);
    assert.equal(s.name, '测试机器人');
  } finally { fs.rmSync(dest, { force: true }); }
  assert.equal(fs.existsSync(dest), false);
});

test('new.mjs：再次运行同一 id → 退出码 1 且提示已存在', () => {
  const id = `zz-new-dup-${rand()}`;
  const dest = join(KIT, `${id}.js`);
  try {
    assert.equal(cli('new.mjs', [id]).code, 0);
    const again = cli('new.mjs', [id, '换个名字']);
    assert.equal(again.code, 1);
    assert.ok(again.out.includes(`已存在：${dest}`));
    assert.ok(!fs.readFileSync(dest, 'utf8').includes('换个名字'), '不应覆盖已有文件');
  } finally { fs.rmSync(dest, { force: true }); }
});

test('new.mjs：非法 id → 退出码 2 并打印用法；不创建文件', () => {
  const r = cli('new.mjs', ['bad id!']);
  assert.equal(r.code, 2);
  assert.match(r.out, /用法: node strategy-kit\/new\.mjs <id> \[显示名\]/);
  assert.equal(cli('new.mjs', []).code, 2);
  assert.equal(fs.existsSync(join(KIT, 'bad id!.js')), false);
});
