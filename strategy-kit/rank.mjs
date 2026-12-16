#!/usr/bin/env node
// 多版本排名 / 直接对打 / 自博弈循环赛 —— 训练迭代时判断"新版本是否真的更好"。
//
// 用法：
//   node strategy-kit/rank.mjs a.js b.js ... [--games N] [--seed 基串] [--teams 4] [--vs a,b,c] [--json]
//       每个文件在【相同地图种子】下分别对同一组对手打 N 场（--teams N：改为 N 方混战），按 score 排名（与 check.mjs 同一口径）
//       默认对手 = 三个官方策略（标准分）；--vs 指定任意对手（id / 文件 / strategy-kit 里的文件，训练用），
//       此时 score = 对各对手胜率的等权平均，不评级、不与标准分可比
//   node strategy-kit/rank.mjs --duel a.js b.js [--games N] [--seed 基串] [--json]
//       两个策略直接对打：逐场轮换红蓝方；同一个文件可以和自己打
//   node strategy-kit/rank.mjs --round-robin a.js b.js c.js ... [--games N] [--seed 基串] [--json]
//       循环赛（自博弈梯子）：列表里每两个策略都对打一遍（同种子、轮换红蓝方），输出两两胜率矩阵 + 按平均胜率排名
// 参数可以是文件路径，也可以是 strategies/ 里的 id（demo-attack / demo-defense / example）。
import { basename } from 'node:path';
import { evaluate, duel, r3, resolveStrategyPath, loadStrategySpec, LEVEL_NAMES } from './lib/eval.mjs';
import { parseArgs, parseVs } from './lib/args.mjs';

const USAGE = '用法: node strategy-kit/rank.mjs <a> <b> ... [--games N] [--seed 基串] [--teams N] [--vs a,b,…] [--json]\n' +
  '      node strategy-kit/rank.mjs --duel <a> <b> [--games N] [--seed 基串] [--json]\n' +
  '      node strategy-kit/rank.mjs --round-robin <a> <b> <c> ... [--games N] [--seed 基串] [--json]';
const { opts, files } = parseArgs(process.argv.slice(2), { value: ['games', 'seed', 'teams', 'vs'], bool: ['duel', 'round-robin', 'json'] });
const opt = (name, def) => (opts[name] === undefined ? def : opts[name]);
const json = !!opt('json', false);
const games = Math.max(1, Math.round(Number(opt('games', 20))) || 20);
const seed = String(opt('seed', 'standard'));
const teams = opt('teams', false) ? Math.min(8, Math.max(2, Math.round(Number(opt('teams', 4))) || 4)) : 2;
const vs = parseVs(opt('vs', null));
const load = (f) => loadStrategySpec(resolveStrategyPath(f), { quiet: true });
const pct = (x) => `${Math.round(x * 100)}%`;
// 短标签：官方策略用中文，其它用文件名（去扩展名）；重名时加序号
const SHORT = { example: '示例', 'demo-attack': '进攻', 'demo-defense': '防守' };
const short = (f) => SHORT[f] ?? (basename(String(f)).replace(/\.js$/, '').slice(0, 10) || '?');

if (opt('vs', null) && !vs) { console.log('--vs 需要至少一个对手（逗号分隔的策略 id 或文件）\n' + USAGE); process.exit(2); }
if (vs && teams >= 3 && vs.length !== teams - 1) { console.log(`--teams ${teams} 的混战需要正好 ${teams - 1} 个对手（--vs 逗号分隔），收到 ${vs.length} 个\n` + USAGE); process.exit(2); }

// ── --duel：两个策略直接对打 ─────────────────────────────────────────
if (opt('duel', false)) {
  if (files.length < 2) { console.log(USAGE); process.exit(2); }
  const a = await load(files[0]);
  const b = await load(files[1]);
  const r = await duel(a, b, { games, seed });
  r.a = a.id; r.b = b.id; r.seed = seed;
  const err = r.exceptionsA || r.exceptionsB ? `  异常 ${r.exceptionsA}/${r.exceptionsB}` : '';
  if (json) console.log(JSON.stringify(r));
  else console.log(`直接对打  ${a.name}（${files[0]}）  vs  ${b.name}（${files[1]}）   ${games} 场 × 3 回合，逐场轮换红蓝方，种子=${seed}\n  ${a.name} 胜 ${r.winsA}  平 ${r.draws}  ${b.name} 胜 ${r.winsB}  → ${a.name} 胜率 ${pct(r.winRateA)}（平局记半胜）  击杀 ${r.killsA}/${r.killsB}  超时回合 ${r.timeouts}/${r.rounds}${err}\n  提示：20 场胜率涨落约 ±11 个百分点，差值小于它别下结论（--games 40 或换 --seed 复核）。`);
  process.exit(r.exceptionsA || r.exceptionsB ? 1 : 0);
}

// ── --round-robin：循环赛（自博弈梯子） ─────────────────────────────
if (opt('round-robin', false)) {
  if (files.length < 2) { console.log('--round-robin 至少需要 2 个策略\n' + USAGE); process.exit(2); }
  const specs = [], failed = [];
  for (const f of files) {
    try { specs.push({ f: String(f), spec: await load(f) }); }
    catch (e) { failed.push(`${f}：${(e && e.message) || e}`); }
  }
  if (specs.length < 2) { console.log(`可加载的策略不足 2 个${failed.length ? '：\n  ✘ ' + failed.join('\n  ✘ ') : ''}`); process.exit(2); }
  const used = new Map();
  const label = specs.map(({ f }) => { const base = short(f), n = used.get(base) || 0; used.set(base, n + 1); return n ? `${base}#${n + 1}` : base; });
  const n = specs.length;
  const matrix = specs.map(() => Array(n).fill(null));           // matrix[i][j] = i 对 j 的胜率（平局记半胜）
  const pairs = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const r = await duel(specs[i].spec, specs[j].spec, { games, seed });
    matrix[i][j] = r.winRateA; matrix[j][i] = 1 - r.winRateA;
    pairs.push({ i, j, ...r });
  }
  const avg = specs.map((_, i) => matrix[i].reduce((s, v, j) => s + (i === j ? 0 : v), 0) / (n - 1));
  const order = specs.map((_, i) => i).sort((x, y) => avg[y] - avg[x]);
  const bad = pairs.filter((p) => p.exceptionsA || p.exceptionsB);
  if (json) {
    console.log(JSON.stringify({ mode: 'round-robin', seed, games, failed, rows: order.map((i) => ({ file: specs[i].f, id: specs[i].spec.id, name: specs[i].spec.name, avgWinRate: r3(avg[i]), winRateVs: Object.fromEntries(order.filter((j) => j !== i).map((j) => [label[j], r3(matrix[i][j])])) })), pairs: pairs.map((p) => ({ a: label[p.i], b: label[p.j], winsA: p.winsA, draws: p.draws, winsB: p.winsB, winRateA: r3(p.winRateA), killsA: p.killsA, killsB: p.killsB, timeouts: p.timeouts, exceptionsA: p.exceptionsA, exceptionsB: p.exceptionsB })) }));
    process.exit(bad.length ? 1 : 0);
  }
  // 按显示宽度对齐（中文算 2 列）
  const dw = (s) => [...s].reduce((n, ch) => n + (ch.codePointAt(0) > 0x2e7f ? 2 : 1), 0);
  const padW = (s, width) => s + ' '.repeat(Math.max(0, width - dw(s)));
  const w = Math.max(8, ...label.map((l) => dw(l) + 2));
  console.log(`循环赛  ${n} 个策略，每对 ${games} 场 × 3 回合，逐场轮换红蓝方，种子=${seed}${failed.length ? `\n  ✘ 无法加载：${failed.join('；')}` : ''}\n`);
  console.log('两两胜率（行 对 列，平局记半胜）：\n');
  console.log(padW('', w) + padW('平均', w) + order.map((j) => padW(label[j], w)).join(''));
  order.forEach((i) => console.log(padW(label[i], w) + padW(pct(avg[i]), w) + order.map((j) => padW(i === j ? '—' : pct(matrix[i][j]), w)).join('')));
  console.log('\n排名（平均胜率）：');
  order.forEach((i, k) => console.log(`  ${String(k + 1).padStart(2)}  ${padW(label[i], w)}${pct(avg[i]).padStart(5)}   ${specs[i].spec.name}（${specs[i].f}）`));
  for (const p of bad) console.log(`  ⚠ 异常  ${label[p.i]} vs ${label[p.j]}：${label[p.i]} ${p.exceptionsA} 条 / ${label[p.j]} ${p.exceptionsB} 条——先修再比`);
  console.log('\n提示：只和自己（或自己的历史版本）打会过拟合——循环赛名次高 ≠ 标准分高，定级仍用 check.mjs（对手为官方三策略）；20 场胜率涨落约 ±11 个百分点，相邻名次差小于它算并列。');
  process.exit(bad.length ? 1 : 0);
}

// ── 默认：每个文件对同一组对手评估后排名 ────────────────────────────
if (!files.length) { console.log(USAGE); process.exit(2); }
const rows = [];
for (const f of files) {
  try {
    const cand = await load(f);
    const res = await evaluate(cand, { games, seed, teams, vs });
    rows.push({ file: String(f), id: res.id, name: res.name, score: res.score, level: res.level, levelName: res.levelName, vs: res.vs, compliant: res.compliant, exceptions: res.exceptions, problems: res.problems, results: res.results, melee: res.melee });
  } catch (e) {
    rows.push({ file: String(f), id: '?', name: '?', score: 0, level: 0, levelName: '无法加载', vs, compliant: false, exceptions: 0, problems: [(e && e.message) || String(e)], results: {} });
  }
}
rows.sort((x, y) => y.score - x.score);
if (json) { console.log(JSON.stringify({ seed, games, teams, vs, rows })); process.exit(0); }

const melee = teams >= 3, custom = !!vs;
const cols = [...new Set(rows.flatMap((r) => Object.keys(r.results)))].slice(0, 4);
const colLabel = (k) => (custom ? short(k) : k === 'example' ? '对示例' : k === 'demo-attack' ? '对进攻' : '对防守').padEnd(8);
const wdl = (x) => (x ? `${String(x.wins).padStart(2)}胜${x.draws}平` : '   —   ');
console.log(melee
  ? `排名  （${teams} 方混战${custom ? `，对手 ${vs.join(', ')}` : '，对手为官方三策略'}，${games} 场 × 3 回合，种子=${seed}；score = 100×(${teams}−平均名次)/${teams - 1}，随机 ≈ 50${custom ? '；自定义对手不评级' : ''}）\n`
  : `排名  （${custom ? `对手 ${vs.join(', ')}` : '对手为官方三策略'}，每个对手 ${games} 场 × 3 回合，种子=${seed}；score = ${custom ? '对各对手胜率的等权平均，自定义对手不评级、不与标准分可比' : '0.4×对示例 + 0.3×对进攻 + 0.3×对防守 的胜率，平局记半胜'}）\n`);
console.log(melee ? '  #   score  等级      策略                     夺冠率  前二率  均名次  存活率  异常' : `  #   score  等级      策略                     ${cols.map(colLabel).join('  ')} 异常`);
rows.forEach((r, i) => {
  const m = r.melee || {};
  const body = melee
    ? `${String(Math.round((m.winRate || 0) * 100)).padStart(4)}%  ${String(Math.round((m.top2Rate || 0) * 100)).padStart(4)}%  ${String(m.avgRank ?? '—').padStart(5)}  ${String(Math.round((m.survivalRate || 0) * 100)).padStart(4)}%`
    : cols.map((k) => wdl(r.results[k]).padEnd(8)).join('  ');
  const level = r.compliant ? (r.vs ? '自定义' : r.levelName) : '不合规';
  console.log(`${String(i + 1).padStart(3)}   ${String(r.score).padStart(5)}  ${level.padEnd(8)}  ${(r.name + ' (' + r.file + ')').padEnd(24).slice(0, 24)}  ${body}  ${r.exceptions || ''}`);
  if (!r.compliant) for (const p of r.problems) console.log(`        ✘ ${p}`);
});
console.log(`\n提示：同一种子下 score 差距 < 约 6 分（20 场）属于噪声；要做可靠结论请 --games 40 或换 --seed 复核。两个版本谁更强用 --duel / --round-robin 直接对打。`);
