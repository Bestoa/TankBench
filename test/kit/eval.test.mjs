// strategy-kit/lib/eval.mjs：常量、纯函数、按槽位登记、对局统计、评估与对打（单元 + 少量集成）。
// 独立运行：node --test test/kit/eval.test.mjs
// 临时策略文件放 os.tmpdir()，finally 清理；需要落到 strategy-kit/ 的用例（resolveStrategyPath）也逐个清理。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { join, resolve, relative } from 'node:path';
import {
  KIT_DIR, ROOT, OPPONENTS, OPPONENT_WEIGHTS, LEVEL_NAMES, LEVELS, T, T_MELEE, MELEE_LINEUP,
  errSummary, firstUserFrame, timed, timingSummary, staticCheck, resolveStrategyPath, lineupRegistry,
  runMatchup, runMelee, evaluate, duel, loadStrategySpec,
} from '../../strategy-kit/lib/eval.mjs';
import { Match } from '../../src/engine/match.js';
import { idle, scripted, quiet } from '../helpers.mjs';

// ---------------------------------------------------------------- 工具
const tmpDir = () => fs.mkdtempSync(join(os.tmpdir(), 'tb-kit-'));
async function withTmp(fn) {
  const dir = tmpDir();
  try { return await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const write = (dir, name, code) => { const f = join(dir, name); fs.writeFileSync(f, code); return f; };
const IDLE = (id, name = id) => `export default { id: '${id}', name: '${name}', create() { return { decide() { return undefined; } }; } };\n`;
// 每 7 步抛一次：引擎每车每 3 秒最多记 1 条战报、每回合 60 次后停用，所以 exceptions ≥ 1、exceptionCount 更大
const BOOM = (id) => `export default { id: '${id}', name: '抛异常', create() { let n = 0; return { decide() { if (n++ % 7 === 0) throw new Error('probe boom'); return { throttle: 0, turn: 0, aim: 0, fire: false }; } }; } };\n`;
const round1 = (x) => Math.round(x * 10) / 10;

// ---------------------------------------------------------------- 常量
test('常量：官方对手与权重一一对应且权重和为 1', () => {
  assert.deepEqual(OPPONENTS, ['example', 'demo-attack', 'demo-defense']);
  assert.deepEqual(Object.keys(OPPONENT_WEIGHTS).sort(), [...OPPONENTS].sort());
  const sum = OPPONENTS.reduce((a, o) => a + OPPONENT_WEIGHTS[o], 0);
  assert.ok(Math.abs(sum - 1) < 1e-12, `权重和 = ${sum}`);
  assert.equal(OPPONENT_WEIGHTS.example, 0.4);
});

test('常量：等级名、等级值、阈值', () => {
  assert.deepEqual(LEVEL_NAMES, ['不合规', '可用', '良好', '优秀']);
  assert.deepEqual(LEVELS, { usable: 1, good: 2, excellent: 3 });
  assert.deepEqual(T, { l1ex: 0.35, l2ex: 0.55, l2demo: 0.45, l3: 0.6 });
  assert.deepEqual(T_MELEE, { l1: 45, l2: 55, l3: 65, timeoutRate: 0.5 });
});

test('常量：官方三个策略与 kit-verify 的文件都存在；KIT_DIR / ROOT 指向正确目录', () => {
  assert.deepEqual(MELEE_LINEUP, OPPONENTS);
  for (const id of OPPONENTS) assert.ok(fs.existsSync(join(ROOT, 'strategies', `${id}.js`)), `缺 strategies/${id}.js`);
  assert.ok(fs.existsSync(join(KIT_DIR, 'samples', 'kit-verify.js')));
  assert.equal(resolve(KIT_DIR, '..'), ROOT);
  assert.ok(fs.existsSync(join(ROOT, 'src', 'engine', 'match.js')));
});

// ---------------------------------------------------------------- errSummary
test('errSummary：只有抛异常 / 只有警告 / 两者都有，三种文案（参数 = 警告条数, 真实异常次数）', () => {
  assert.equal(errSummary(0, 3), 'decide() 抛出异常 3 次');
  assert.equal(errSummary(2, 0), 'decide() 没有抛异常，但战报有 2 条警告（cmd 或 api 参数含非有限数 / rng 区间写反等）');
  assert.equal(errSummary(3, 2), '策略错误：抛异常 2 次，另有 3 条 cmd/api 参数警告');
  assert.equal(errSummary(0, 0), 'decide() 没有抛异常，但战报有 0 条警告（cmd 或 api 参数含非有限数 / rng 区间写反等）');
  // 真实异常次数可以远大于战报条数（每 3 秒最多 1 条）：文案里不能出现负数
  assert.equal(errSummary(0, 61), 'decide() 抛出异常 61 次');
});

// ---------------------------------------------------------------- firstUserFrame
test('firstUserFrame：跳过 src/engine 与 node:internal 帧，返回第一条用户帧（去掉 at）', () => {
  const stack = [
    'Error: boom',
    '    at decide (file:///x/strategies/mybot.js:42:11)',
    '    at World._think (/x/src/engine/world.js:300:5)',
    '    at World.step (/x/src/engine/world.js:120:3)',
    '    at node:internal/main/run_main_module:36:49',
  ].join('\n');
  assert.equal(firstUserFrame(stack), 'decide (file:///x/strategies/mybot.js:42:11)');
  // 引擎帧在前、用户帧在后
  const stack2 = 'Error\n    at World._think (/x/src/engine/world.js:300:5)\n    at decide (/x/mybot.js:1:1)';
  assert.equal(firstUserFrame(stack2), 'decide (/x/mybot.js:1:1)');
  // async 前缀去掉
  assert.equal(firstUserFrame('Error\n    at async decide (/x/mybot.js:2:3)'), 'decide (/x/mybot.js:2:3)');
});

test('firstUserFrame：null / 空串 / 只有引擎帧 → null', () => {
  assert.equal(firstUserFrame(null), null);
  assert.equal(firstUserFrame(''), null);
  assert.equal(firstUserFrame(undefined), null);
  assert.equal(firstUserFrame('Error\n    at World.step (/x/src/engine/world.js:1:1)\n    at node:internal/x:1:1'), null);
});

// ---------------------------------------------------------------- timed / timingSummary
test('timed：透传 params 给原 create（修复回归）', () => {
  let got;
  const spec = timed(scripted('p', () => undefined, { params: { k: 1 }, onCreate(api, p) { got = p; } }));
  spec.create({}, { k: 2 });
  assert.deepEqual(got, { k: 2 });
});

test('timed：包装 decide 并统计 calls / totalMs / maxMs，返回值原样透传', () => {
  const cmd = { throttle: 1 };
  const raw = scripted('t', () => cmd);
  const spec = timed(raw);
  assert.equal('stat' in raw, false);                      // 不污染原对象
  const brain = spec.create({});
  assert.equal(spec.stat.calls, 0);
  assert.equal(brain.decide({}), cmd);
  assert.equal(brain.decide({}), cmd);
  assert.equal(brain.decide({}), cmd);
  assert.equal(spec.stat.calls, 3);
  assert.ok(spec.stat.totalMs >= 0);
  assert.ok(spec.stat.maxMs >= 0 && spec.stat.maxMs <= spec.stat.totalMs);
  assert.equal(spec.id, 't');
});

test('timed：create 返回的对象没有 decide 时不包装', () => {
  const none = timed({ id: 'n', name: 'n', create() { return null; } });
  assert.equal(none.create({}), null);
  const obj = {};
  const noDecide = timed({ id: 'o', name: 'o', create() { return obj; } });
  assert.equal(noDecide.create({}), obj);
  assert.equal(noDecide.stat.calls, 0);
});

test('timingSummary：0 次调用 avgMs = 0；有调用时保留 3 位小数', () => {
  assert.deepEqual(timingSummary({ calls: 0, totalMs: 0, maxMs: 0 }), { calls: 0, avgMs: 0, maxMs: 0 });
  assert.deepEqual(timingSummary({ calls: 0, totalMs: 5, maxMs: 1 }), { calls: 0, avgMs: 0, maxMs: 1 });
  assert.deepEqual(timingSummary({ calls: 4, totalMs: 0.004, maxMs: 0.0033333 }), { calls: 4, avgMs: 0.001, maxMs: 0.003 });
});

// ---------------------------------------------------------------- staticCheck
test('staticCheck：干净代码返回 []', () => {
  const clean = `export default {\n  id: 'x', name: 'x',\n  create(api, params) { const p = { a: 1, ...params }; return { decide(obs) { return api.dodge(obs.self, obs.bullets); } }; },\n};\n`;
  assert.deepEqual(staticCheck(clean), []);
});

test('staticCheck：import（静态与动态）都被检出', () => {
  const a = staticCheck("import x from 'y';\nexport default { id: 'x', name: 'x', create() { return { decide() {} }; } };\n");
  assert.equal(a.length, 1);
  assert.match(a[0], /包含 import/);
  const b = staticCheck("export default { id: 'x', name: 'x', create() { return { decide() { return import('z'); } }; } };\n");
  assert.equal(b.length, 1);
  assert.match(b[0], /包含 import/);
});

test('staticCheck：各禁用项分别被检出且文案含该项名字', () => {
  const wrap = (body) => `export default { id: 'x', name: 'x', create() { return { decide(obs) { ${body} } }; } };\n`;
  const cases = [
    ['const r = Math.random();', /Math\.random/],
    ['setTimeout(() => 1, 0);', /setTimeout/],
    ['setInterval(() => 1, 0);', /setTimeout/],
    ['const f = async () => 1;', /async/],
    ['const v = await x;', /async/],
    ['const p = new Promise((r) => r(1));', /async/],
    ["fetch('/x');", /fetch/],
    ["localStorage.getItem('a');", /localStorage/],
    ['document.title;', /document/],
    ['window.location;', /window/],
    ['console.log(1);', /console/],
    ["require('fs');", /require/],
  ];
  for (const [body, re] of cases) {
    const problems = staticCheck(wrap(body));
    assert.equal(problems.length, 1, `${body} → ${JSON.stringify(problems)}`);
    assert.match(problems[0], /^使用了禁用项：/);
    assert.match(problems[0], re);
  }
  // 多个禁用项全部列出
  const many = staticCheck(wrap('console.log(Math.random());'));
  assert.equal(many.length, 2);
});

// ---------------------------------------------------------------- resolveStrategyPath
test('resolveStrategyPath：官方 id、kit-verify、绝对路径、相对路径、不存在的 id', () => {
  assert.equal(resolveStrategyPath('example'), join(ROOT, 'strategies', 'example.js'));
  assert.equal(resolveStrategyPath('demo-attack'), join(ROOT, 'strategies', 'demo-attack.js'));
  assert.equal(resolveStrategyPath('kit-verify'), join(KIT_DIR, 'samples', 'kit-verify.js'));
  const abs = join(ROOT, 'strategies', 'demo-defense.js');
  assert.equal(resolveStrategyPath(abs), abs);
  const rel = relative(process.cwd(), abs);
  assert.equal(resolveStrategyPath(rel), abs);
  const missing = resolveStrategyPath('zz-no-such-strategy-xyz');
  assert.equal(missing, resolve('zz-no-such-strategy-xyz'));   // 不抛错，返回 resolve 后的路径
  assert.equal(fs.existsSync(missing), false);
});

test('resolveStrategyPath：strategy-kit/ 里的工作文件不按裸 id 解析（别人的未完成工作看不见），带 .js 的路径可以，用后删除', () => {
  const id = `zz-resolve-${Math.random().toString(36).slice(2, 8)}`;
  const file = join(KIT_DIR, `${id}.js`);
  fs.writeFileSync(file, IDLE(id));
  try {
    assert.notEqual(resolveStrategyPath(id), file, '裸 id 只解析公开策略（strategies/、samples/）');
    assert.equal(fs.existsSync(resolveStrategyPath(id)), false, '--vs <id> 找不到别人 kit 里的工作文件');
    assert.equal(resolveStrategyPath(`${id}.js`), file, '自己的文件带 .js（相对 strategy-kit/）可以解析');
    assert.equal(resolveStrategyPath(relative(process.cwd(), file)), file, '或者相对路径');
  } finally { fs.rmSync(file, { force: true }); }
  assert.equal(fs.existsSync(file), false);
});

// ---------------------------------------------------------------- lineupRegistry
test('lineupRegistry：同 id 的两份策略得到不同键，各自指向各自的对象', () => {
  const a = idle('same'), b = idle('same'), c = idle('other');
  const { registry, ids } = lineupRegistry([a, b, c]);
  assert.deepEqual(ids, ['same', 'same#2', 'other']);
  assert.equal(registry.get('same'), a);
  assert.equal(registry.get('same#2'), b);
  assert.equal(registry.get('other'), c);
  assert.equal(registry.size, 3);
  // 第三份同 id → #3
  assert.deepEqual(lineupRegistry([a, b, idle('same')]).ids, ['same', 'same#2', 'same#3']);
});

test('lineupRegistry：不同 id 不加后缀', () => {
  const { ids, registry } = lineupRegistry([idle('a'), idle('b')]);
  assert.deepEqual(ids, ['a', 'b']);
  assert.equal(registry.has('b#2'), false);
});

test('lineupRegistry：交给 Match 后每个队伍跑各自的代码，引擎事件里的 strategy 仍是原 id', async () => {
  // create 抛异常会立刻进战报：用不同的异常文案区分"这队到底跑了哪份代码"
  const a = scripted('same', () => undefined, { onCreate() { throw new Error('boom-a'); } });
  const b = scripted('same', () => undefined, { onCreate() { throw new Error('boom-b'); } });
  const { registry, ids } = lineupRegistry([a, b]);
  const events = [];
  const match = new Match(() => ({ teams: 2, strategyIds: ids, rounds: 1, seed: 'lineup' }), registry);
  match.onEvent = (ev) => events.push(ev);
  await quiet(() => match.start());
  const errors = events.filter((e) => e.type === 'error');
  assert.deepEqual(errors.map((e) => [e.team, e.strategy, e.message]), [[0, 'same', 'boom-a'], [1, 'same', 'boom-b']]);
});

// ---------------------------------------------------------------- runMatchup
test('runMatchup：字段齐全，胜负平之和与回合数等于场数，winRate 平局记半胜，候选 decide 被计时', async () => {
  const s = await runMatchup(idle('cand-idle'), 'example', { games: 2, rounds: 1, seed: 'rm' });
  for (const k of ['opp', 'games', 'wins', 'draws', 'losses', 'exceptions', 'exceptionCount', 'timeouts', 'rounds', 'kills', 'deaths', 'shots', 'hits', 'hpLeft', 'errorSamples', 'perGame', 'winRate', 'decidedWinRate', 'timeoutRate', 'accuracy', 'decideMs']) assert.ok(k in s, `缺字段 ${k}`);
  assert.equal(s.opp, 'example');
  assert.equal(s.games, 2);
  assert.equal(s.wins + s.draws + s.losses, 2);
  assert.equal(s.rounds, 2);
  assert.equal(s.winRate, (s.wins + 0.5 * s.draws) / 2);
  assert.equal(s.decidedWinRate, 2 > s.draws ? s.wins / (2 - s.draws) : 0);
  assert.equal(s.timeoutRate, s.timeouts / s.rounds);
  assert.equal(s.exceptions, 0);
  assert.deepEqual(s.errorSamples, []);
  assert.deepEqual(s.perGame, []);
  assert.ok(s.decideMs.calls > 0);
  // 静止的候选打不过会来找它的 example
  assert.equal(s.wins, 0);
});

test('runMatchup：候选 decide 抛异常 → exceptions > 0，样例带 @ 与策略文件路径', async () => withTmp(async (dir) => {
  const spec = await loadStrategySpec(write(dir, 'boom.js', BOOM('boom')));
  const s = await quiet(() => runMatchup(spec, 'example', { games: 1, rounds: 1, seed: 'rm-boom' }));
  assert.ok(s.exceptions > 0, '应有战报错误');
  assert.ok(s.exceptionCount >= s.exceptions);
  assert.equal(s.errorSamples.length, 1, '同一条只留一份');
  assert.match(s.errorSamples[0], /^probe boom  @ /);
  assert.ok(s.errorSamples[0].includes(dir), s.errorSamples[0]);
  assert.ok(s.errorSamples[0].includes('boom.js'), s.errorSamples[0]);
}));

// ---------------------------------------------------------------- duel
test('duel：逐场轮换红蓝方（偶数场 a 为队伍 0），胜负平之和 = 场次，winRateA 平局记半胜', async () => {
  const aTeams = [], bTeams = [];
  const a = scripted('a', () => undefined, { onCreate(api) { aTeams.push(api.team); } });
  const b = scripted('b', () => undefined, { onCreate(api) { bTeams.push(api.team); } });
  const s = await duel(a, b, { games: 4, rounds: 1, seed: 'duel' });
  assert.deepEqual(aTeams, [0, 1, 0, 1]);
  assert.deepEqual(bTeams, [1, 0, 1, 0]);
  assert.equal(s.games, 4);
  assert.equal(s.rounds, 1);
  assert.equal(s.winsA + s.winsB + s.draws, 4);
  assert.equal(s.winRateA, (s.winsA + 0.5 * s.draws) / 4);
  assert.equal(s.exceptionsA, 0);
  assert.equal(s.exceptionsB, 0);
  assert.equal(typeof s.timeouts, 'number');
  assert.ok(s.killsA >= 0 && s.killsB >= 0);
});

test('duel：同一个文件和自己打（同一个 spec 对象传两次），无异常、结果自洽', async () => withTmp(async (dir) => {
  const file = write(dir, 'charger.js', `export default { id: 'charger-file', name: '冲锋', create() { return { decide() { return { throttle: 1, turn: 0, aim: 0, fire: true }; } }; } };\n`);
  const spec = await loadStrategySpec(file);
  const s = await duel(spec, spec, { games: 2, rounds: 1, seed: 'self' });
  assert.equal(s.winsA + s.winsB + s.draws, 2);
  assert.equal(s.exceptionsA, 0);
  assert.equal(s.exceptionsB, 0);
  assert.equal(s.winRateA, (s.winsA + 0.5 * s.draws) / 2);
  // 两队各自的击杀都记到了自己名下（同 id 不互相覆盖：若覆盖，一队的击杀会一直为 0 或两边完全相同）
  assert.ok(Number.isInteger(s.killsA) && Number.isInteger(s.killsB));
}));

// ---------------------------------------------------------------- runMelee
test('runMelee：名次、分数公式、各计数与回合数一致', async () => {
  const s = await runMelee(idle('cand'), { teams: 3, opponents: ['example', 'demo-attack'], games: 3, rounds: 1, seed: 'melee', verbose: true });
  assert.equal(s.teams, 3);
  assert.deepEqual(s.lineup, ['cand', 'example', 'demo-attack']);
  assert.equal(s.games, 3);
  assert.equal(s.rounds, 3);
  assert.equal(s.wins + s.draws + s.losses, 3);
  assert.ok(s.avgRank >= 1 && s.avgRank <= 3, `avgRank=${s.avgRank}`);
  assert.equal(s.score, round1(100 * (3 - s.avgRank) / 2));
  assert.equal(s.winRate, (s.wins + 0.5 * s.draws) / 3);
  assert.equal(s.top2Rate, s.top2 / 3);
  assert.equal(s.survivalRate, s.survived / 3);
  assert.equal(s.timeoutRate, s.timeouts / 3);
  assert.equal(s.exceptions, 0);
  assert.ok(s.decideMs.calls > 0);
  // 逐场名次与汇总一致，且每场名次都在 [1, teams] 内
  const ranks = s.perGame.flatMap((g) => g.ranks);
  assert.equal(s.perGame.length, 3);
  assert.deepEqual(s.perGame.map((g) => g.slot), [0, 1, 2]);           // 轮换出生位
  for (const r of ranks) assert.ok(r >= 1 && r <= 3, `名次 ${r}`);
  assert.equal(s.rankSum, ranks.reduce((x, y) => x + y, 0));
  assert.equal(s.avgRank, Math.round((s.rankSum / 3) * 1000) / 1000);
  assert.equal(s.top2, ranks.filter((r) => r <= 2).length);
});

test('runMelee：对手数不等于 teams−1 抛错；teams < 3 抛错', async () => {
  await assert.rejects(runMelee(idle('c'), { teams: 3, opponents: ['example'] }), /混战需要 teams-1 = 2 个对手，收到 1/);
  await assert.rejects(runMelee(idle('c'), { teams: 2, opponents: ['example'] }), /混战至少 3 方/);
});

// 回归：全员在同一步阵亡（锁圈同归于尽 / 最后一发互射）时回合以 elimination 平局结束，killOrder 含全部队伍；
// 旧公式默认"有幸存者"（名次从 2 起），4 方全静止时候选名次成了 5 / 4 / 3 / 2（名次 5 > teams 4），avgRank 3.5、score 16.7。
// 现在最后倒下的算第 1：4 方全静止 → 名次 1~4 各一次，avgRank 2.5、score 50（= 随机水平）
test('runMelee：全员同一步阵亡的平局里，名次不应超过 teams', async () => withTmp(async (dir) => {
  const f = write(dir, 'idle.js', IDLE('idle'));
  const s = await runMelee(idle('c'), { teams: 4, opponents: [f, f, f], games: 4, rounds: 1, seed: 'mutual', verbose: true });
  for (const g of s.perGame) for (const r of g.ranks) assert.ok(r >= 1 && r <= 4, `名次 ${r} 不在 1~4`);
  assert.deepEqual(s.perGame.map((g) => g.ranks[0]).sort(), [1, 2, 3, 4], '轮换出生位：四个名次各一次');
  assert.equal(s.avgRank, 2.5);
  assert.equal(s.score, 50);
  assert.equal(s.wins + s.losses, 0, '同归于尽：无冠军也无败者');
  assert.equal(s.draws, 4, '候选与最高血量（0）并列 → 记平局');
}));

// ---------------------------------------------------------------- evaluate
test('evaluate：静止候选走标准 1v1 —— 合规、未达可用、results 键是三个官方 id、分数公式', async () => withTmp(async (dir) => {
  const spec = await loadStrategySpec(write(dir, 'idle.js', IDLE('ev-idle')));
  const res = await evaluate(spec, { games: 1, seed: 'ev' });
  assert.equal(res.id, 'ev-idle');
  assert.equal(res.file, join(dir, 'idle.js'));
  assert.equal(res.compliant, true);
  assert.equal(res.vs, null);
  assert.equal(res.teams, 2);
  assert.equal(res.level, 0);
  assert.equal(res.levelName, '合规但未达「可用」');
  assert.equal(res.exceptions, 0);
  assert.deepEqual(res.problems, []);
  assert.deepEqual(Object.keys(res.results), OPPONENTS);
  assert.deepEqual(res.needs, { l1ex: 1, l2ex: 1, l2demo: 1, l3: 1 });   // games=1 → ceil(1×阈值)=1
  const weighted = OPPONENTS.reduce((a, o) => a + OPPONENT_WEIGHTS[o] * res.results[o].winRate, 0);
  assert.equal(res.score, round1(100 * weighted));
  assert.equal(res.melee, undefined);
  assert.equal('reached' in res, false);                 // reached 由 check.mjs 追加
  assert.ok(res.decideMs.calls > 0);
  assert.equal(typeof res.timeoutRate, 'number');
}));

test('evaluate：vs 自定义对手 —— 回显、不评级、分数 = 各对手胜率等权平均、needs 为空', async () => withTmp(async (dir) => {
  const spec = await loadStrategySpec(write(dir, 'idle.js', IDLE('ev-vs')));
  const res = await evaluate(spec, { games: 1, seed: 'ev', vs: ['example', 'example'] });
  assert.deepEqual(res.vs, ['example']);                 // 去重
  assert.deepEqual(Object.keys(res.results), ['example']);
  assert.equal(res.level, null);
  assert.equal(res.levelName, '自定义对手（不评级）');
  assert.deepEqual(res.needs, {});
  assert.equal(res.compliant, true);
  assert.equal(res.score, round1(100 * res.results.example.winRate));
  assert.equal(res.timeoutRate, res.results.example.timeouts / res.results.example.rounds);
}));

test('evaluate：teams 显式传 2 走 1v1（修复前被钳成 3 而报"需要 2 个对手"）', async () => withTmp(async (dir) => {
  const spec = await loadStrategySpec(write(dir, 'idle.js', IDLE('ev-t2')));
  const res = await evaluate(spec, { games: 1, seed: 'ev', teams: 2 });
  assert.equal(res.teams, 2);
  assert.deepEqual(Object.keys(res.results), OPPONENTS);
  assert.equal(res.melee, undefined);
  assert.equal(res.compliant, true);
}));

test('evaluate：teams 3 + vs 两个对手 → 走混战，melee 存在且不评级', async () => withTmp(async (dir) => {
  const cand = await loadStrategySpec(write(dir, 'cand.js', IDLE('ev-m3')));
  const a = write(dir, 'a.js', IDLE('opp-a'));
  const b = write(dir, 'b.js', IDLE('opp-b'));
  const res = await evaluate(cand, { games: 1, seed: 'ev', teams: 3, vs: [a, b] });
  assert.equal(res.teams, 3);
  assert.deepEqual(res.vs, [a, b]);
  assert.equal(res.compliant, true);
  assert.equal(res.level, null);
  assert.equal(res.levelName, '自定义对手（不评级）');
  assert.ok(res.melee && typeof res.melee === 'object');
  assert.equal(res.melee.teams, 3);
  assert.equal(res.melee.rounds, 3);                     // evaluate 内部默认 rounds = 3
  assert.equal(res.melee.games, 1);
  assert.deepEqual(res.melee.lineup, ['ev-m3', a, b]);
  assert.deepEqual(Object.keys(res.results), ['melee']);
  assert.equal(res.results.melee, res.melee);
  assert.equal(res.score, res.melee.score);
  assert.equal(res.timeoutRate, res.melee.timeoutRate);
}));

test('evaluate：候选含 import（L0 静态检查）→ 不合规、problems 含文案、不跑对局', async () => withTmp(async (dir) => {
  // 用能被 Node 解析的 import：loadStrategySpec 先 import 模块再校验，不可解析的 import 会直接抛 ERR_MODULE_NOT_FOUND
  const spec = await loadStrategySpec(write(dir, 'imp.js', `import fs from 'node:fs';\n${IDLE('ev-imp')}`));
  const res = await evaluate(spec, { games: 1, seed: 'ev' });
  assert.equal(res.compliant, false);
  assert.equal(res.problems.length, 1);
  assert.match(res.problems[0], /包含 import/);
  assert.equal(res.score, 0);
  assert.equal(res.level, 0);
  assert.equal(res.levelName, '不合规');
  assert.deepEqual(res.results, {});
  assert.equal(res.decideMs.calls, 0);
}));

test('evaluate：试运行就抛异常的候选 → L0 不合规，exceptions > 0、分数 0、样例带出错行', async () => withTmp(async (dir) => {
  const spec = await loadStrategySpec(write(dir, 'boom.js', BOOM('ev-boom')));
  const res = await quiet(() => evaluate(spec, { games: 1, seed: 'ev' }));
  assert.equal(res.compliant, false);                     // L0 含"试运行 1 回合无异常"
  assert.ok(res.exceptions > 0);
  assert.equal(res.score, 0);
  assert.equal(res.level, 0);
  assert.equal(res.levelName, '不合规');
  assert.equal(res.problems.length, 1);
  // 重复抛异常时真实次数（61）远大于战报条数：文案只报异常次数，不会出现负的"警告条数"
  assert.match(res.problems[0], /^decide\(\) 抛出异常 \d+ 次$/);   // 试运行失败：文案不带"——先修再谈分数"后缀
  assert.equal(res.exceptionCount, 61, '真实异常次数：第 61 次后引擎不再调用');
  assert.equal(res.warnEvents, 0);
  assert.equal(res.errorSamples.length, 1);
  assert.ok(res.errorSamples[0].includes(dir));
  assert.deepEqual(res.results, {});
}));

// 回归：errSummary 曾用 (战报条数 − 真实异常次数) 估算"警告条数"，而战报每 3 秒最多 1 条，
// 重复抛异常时文案出现负数："策略错误：抛异常 61 次，另有 -58 条 cmd/api 参数警告"。
test('errSummary：重复抛异常时不应出现负的警告条数', async () => withTmp(async (dir) => {
  const spec = await loadStrategySpec(write(dir, 'boom.js', BOOM('ev-boom2')));
  const res = await quiet(() => evaluate(spec, { games: 1, seed: 'ev' }));
  assert.doesNotMatch(res.problems[0], /-\d+ 条/);
}));

test('evaluate：cmd 含非有限数（只有警告、没有抛异常）→ warnEvents 计数、文案走"警告"分支', async () => withTmp(async (dir) => {
  const code = `export default { id: 'ev-nan', name: 'nan', create() { return { decide() { return { throttle: NaN, turn: 0, aim: 0, fire: false }; } }; } };\n`;
  const spec = await loadStrategySpec(write(dir, 'nan.js', code));
  const res = await quiet(() => evaluate(spec, { games: 1, rounds: 1, seed: 'ev' }));
  assert.equal(res.compliant, false, '试运行就有警告 → L0 不通过');
  assert.equal(res.exceptionCount, 0, '没有抛异常');
  assert.ok(res.warnEvents >= 1, `每 3 秒最多 1 条警告，整回合累计：${res.warnEvents}`);
  assert.equal(res.exceptionCount, 0, '没有抛异常');
  assert.equal(res.warnEvents, res.exceptions, '所有战报错误都是警告');
  assert.match(res.problems[0], /^decide\(\) 没有抛异常，但战报有 \d+ 条警告/);
}));

test('evaluate：试运行通过、正式对局才抛异常 → 合规但"策略异常"，分数 0', async () => withTmp(async (dir) => {
  // 模块级计数：create 的第 1 次是 validateStrategy 的试创建（假 api）、第 2 次是 evaluate 的试运行，都不抛；第 3 次（正式对局）起抛
  const code = `let creates = 0;\nexport default { id: 'ev-late', name: 'late', create() { const n = ++creates; let k = 0; return { decide() { if (n >= 3 && k++ % 7 === 0) throw new Error('late boom'); return { throttle: 0, turn: 0, aim: 0, fire: false }; } }; } };\n`;
  const spec = await loadStrategySpec(write(dir, 'late.js', code));
  const res = await quiet(() => evaluate(spec, { games: 1, seed: 'ev', vs: ['example'] }));
  assert.equal(res.compliant, true);
  assert.ok(res.exceptions > 0);
  assert.equal(res.score, 0);
  assert.equal(res.level, 0);
  assert.equal(res.levelName, '策略异常');
  assert.equal(res.problems.length, 1);
  assert.match(res.problems[0], /先修再谈分数/);
  assert.match(res.problems[0], /late boom  @ /);
}));
