// 试跑一个策略：不需要浏览器，直接在 Node 里与示例机器人（或指定对手）对战并报告结果。
// 规范推荐策略作者用 strategy-kit/run.mjs（带 api.log / 异常出错行 / 耗时）；本工具保留给页面玩家的"更多玩法"。
//
// 用法：
//   node tools/try-strategy.mjs <策略文件.js> [选项]
// 选项：
//   --rounds N    每场比赛的回合数（默认 3）
//   --games N     用不同地图种子打 N 场比赛（默认 1）
//   --teams N     总阵营数，2~8（默认 2；候选为红队，其余为示例机器人）
//   --seed S      第一个地图种子（默认 random）
//   --vs <x>      对手：策略文件路径，或 strategies/ 里的文件名/id（demo-attack / demo-defense / example）
// 退出码：策略有异常或文件不合规 → 1
import { Match } from '../src/engine/match.js';
import { CONFIG } from '../src/engine/config.js';
import { loadStrategySpec } from './lib/strategies.mjs';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
if (!file) {
  console.log('用法: node tools/try-strategy.mjs <策略文件或id> [--rounds N] [--games N] [--teams N] [--seed S] [--vs 对手]');
  process.exit(2);
}
const opt = (name, def) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : def; };
const rounds = Number(opt('rounds', 3)), games = Number(opt('games', 1)), teams = Number(opt('teams', 2));
const seed0 = opt('seed', null);

let failed = 0;
try {
  const cand = await loadStrategySpec(file);
  const opp = await loadStrategySpec(opt('vs', 'example'));
  const registry = new Map([[cand.id, cand], [opp.id, opp]]);
  if (cand.id === opp.id) registry.set(opp.id, opp);
  const ids = Array.from({ length: teams }, (_, i) => (i === 0 ? cand.id : opp.id));

  let totalWins = 0, totalGames = 0, errors = 0;
  for (let g = 0; g < games; g++) {
    const seed = seed0 ? `${seed0}-${g}` : `try-${Math.random().toString(36).slice(2, 8)}`;
    const match = new Match(() => ({ teams, strategyIds: ids, rounds, seed }), registry);
    const lines = [];
    match.onEvent = (ev) => {
      if (ev.type === 'error') { errors++; console.log(`  [策略异常] 队伍${ev.team} ${ev.strategy}: ${ev.message}`); }
      if (ev.type === 'roundEnd') {
        const w = ev.winner === null ? '平局' : (ev.winner === 0 ? '候选胜' : '对手胜');
        lines.push(`  回合 ${ev.round}: ${w} (${ev.reason}, ${match.world.battleTime.toFixed(1)}s)`);
      }
    };
    match.start();
    let steps = 0;
    const maxSteps = Math.round((CONFIG.round.timeLimit + CONFIG.round.countdown + 3.2 + 4) * rounds * 60) + 600;
    while (match.phase !== 'matchOver' && steps < maxSteps) { match.step(1 / 60); steps++; }
    const candWin = match.scores[0] > Math.max(...match.scores.slice(1));
    const draw = match.scores[0] === Math.max(...match.scores.slice(1));
    totalWins += candWin ? 1 : 0; totalGames++;
    const shots = match.world.tanks[0].shots, hits = match.world.tanks[0].hits;
    console.log(`比赛 ${g + 1}/${games} seed=${seed} → 比分 ${cand.name} ${match.scores[0]} : ${opp.name} ${match.scores.slice(1).join(' : ')} | 候选${candWin ? '胜' : draw ? '平' : '负'} | 击杀 ${match.kills.join('/')} | 候选命中率 ${shots ? Math.round((hits / shots) * 100) : 0}%`);
    for (const l of lines) console.log(l);
  }
  console.log(`\n候选策略胜场 ${totalWins}/${totalGames}，策略异常 ${errors} 次`);
  if (errors) failed = 1;
} catch (e) {
  console.log('加载/运行失败: ' + ((e && e.message) || e));
  failed = 1;
}
process.exit(failed);
