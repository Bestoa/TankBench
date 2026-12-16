#!/usr/bin/env node
// 多版本排名 / 直接对打 —— 训练迭代时判断"新版本是否真的更好"。
//
// 用法：
//   node strategy-kit/rank.mjs a.js b.js ... [--games N] [--seed 基串] [--teams 4] [--json]
//       每个文件在【相同地图种子】下分别对三个官方对手打 N 场（--teams 4：改为 4 方混战），按 score 排名（与 check.mjs 同一口径）
//   node strategy-kit/rank.mjs --duel a.js b.js [--games N] [--seed 基串] [--json]
//       两个策略直接对打（a 为红队）
// 参数可以是文件路径，也可以是 strategies/ 里的 id（demo-attack / demo-defense / example）。
import { evaluate, duel, resolveStrategyPath, loadStrategySpec, LEVEL_NAMES } from './lib/eval.mjs';

// 解析参数：--games 20 / --seed dev 这类带值选项的值不会被当成文件名
const opts = {};
const files = [];
const raw = process.argv.slice(2);
for (let i = 0; i < raw.length; i++) {
  const a = raw[i];
  if (a.startsWith('--')) {
    const k = a.slice(2);
    if (raw[i + 1] !== undefined && !raw[i + 1].startsWith('--')) { opts[k] = raw[++i]; } else opts[k] = true;
  } else files.push(a);
}
const opt = (name, def) => (opts[name] === undefined ? def : opts[name]);
const json = !!opt('json', false);
const games = Number(opt('games', 20));
const seed = String(opt('seed', 'standard'));
const teams = opt('teams', false) ? Math.min(8, Math.max(3, Math.round(Number(opt('teams', 4))) || 4)) : 2;
if (opt('duel', false)) {
  if (files.length < 2) { console.log('用法: node strategy-kit/rank.mjs --duel <a> <b> [--games N] [--seed 基串] [--json]'); process.exit(2); }
  const a = await loadStrategySpec(resolveStrategyPath(files[0]), { quiet: true });
  const b = await loadStrategySpec(resolveStrategyPath(files[1]), { quiet: true });
  const r = await duel(a, b, { games, seed });
  r.a = a.id; r.b = b.id; r.seed = seed;
  if (json) console.log(JSON.stringify(r));
  else console.log(`直接对打  ${a.name} vs ${b.name}   ${games} 场 × 3 回合，种子=${seed}\n  ${a.name} 胜 ${r.winsA}  平 ${r.draws}  ${b.name} 胜 ${r.winsB}  → 胜率 ${Math.round(r.winRateA * 100)}%${r.exceptionsA || r.exceptionsB ? `  异常 ${r.exceptionsA}/${r.exceptionsB}` : ''}`);
  process.exit(0);
}
if (!files.length) { console.log('用法: node strategy-kit/rank.mjs <a> <b> ... [--games N] [--seed 基串] [--json]   或   --duel <a> <b>'); process.exit(2); }

const rows = [];
for (const f of files) {
  try {
    const cand = await loadStrategySpec(resolveStrategyPath(f), { quiet: true });
    const res = await evaluate(cand, { games, seed, teams });
    rows.push({ file: f, id: res.id, name: res.name, score: res.score, level: res.level, levelName: res.levelName, compliant: res.compliant, exceptions: res.exceptions, problems: res.problems, results: res.results, melee: res.melee });
  } catch (e) {
    rows.push({ file: f, id: '?', name: '?', score: 0, level: 0, levelName: '无法加载', compliant: false, exceptions: 0, problems: [(e && e.message) || String(e)], results: {} });
  }
}
rows.sort((x, y) => y.score - x.score);
if (json) { console.log(JSON.stringify({ seed, games, teams, rows })); process.exit(0); }

const melee = teams >= 3;
console.log(melee
  ? `排名  （${teams} 方混战，${games} 场 × 3 回合，种子=${seed}；score = 100×(${teams}−平均名次)/${teams - 1}，随机 ≈ 50）\n`
  : `排名  （每个对手 ${games} 场 × 3 回合，种子=${seed}；score = 0.4×对示例 + 0.3×对进攻 + 0.3×对防守 的胜率，平局记半胜）\n`);
console.log(melee ? '  #   score  等级      策略                     夺冠率  前二率  均名次  存活率  异常' : '  #   score  等级      策略                     对示例   对进攻   对防守   异常');
rows.forEach((r, i) => {
  const w = (k) => (r.results[k] ? `${r.results[k].wins}胜${r.results[k].draws}平` : '—');
  const m = r.melee || {};
  const body = melee
    ? `${String(Math.round((m.winRate || 0) * 100)).padStart(4)}%  ${String(Math.round((m.top2Rate || 0) * 100)).padStart(4)}%  ${String(m.avgRank ?? '—').padStart(5)}  ${String(Math.round((m.survivalRate || 0) * 100)).padStart(4)}%`
    : `${w('example').padEnd(8)} ${w('demo-attack').padEnd(8)} ${w('demo-defense').padEnd(8)}`;
  console.log(`${String(i + 1).padStart(3)}   ${String(r.score).padStart(5)}  ${(r.compliant ? r.levelName : '不合规').padEnd(8)}  ${(r.name + ' (' + r.file + ')').padEnd(24).slice(0, 24)}  ${body}  ${r.exceptions || ''}`);
  if (!r.compliant) for (const p of r.problems) console.log(`        ✘ ${p}`);
});
console.log(`\n提示：同一种子下 score 差距 < 约 6 分（20 场）属于噪声；要做可靠结论请 --games 40 或换 --seed 复核。`);
