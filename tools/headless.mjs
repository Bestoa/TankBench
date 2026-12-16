// 无头自检：用 strategies/example.js 跑 2~8 方对战，验证引擎、策略 API 与示例本身无异常且回合能结束
// 用法：npm test  或  node tools/headless.mjs
import { Match } from '../src/engine/match.js';
import { CONFIG } from '../src/engine/config.js';
import { loadStrategySpec } from './lib/strategies.mjs';

const STEP = 1 / 60;
let errors = 0;
const t0 = Date.now();

async function run(teams, seed) {
  const strat = await loadStrategySpec('example');
  const registry = new Map([[strat.id, strat]]);
  const match = new Match(() => ({ teams, strategyIds: new Array(teams).fill(strat.id), rounds: 2, seed }), registry);
  const lines = [];
  match.onEvent = (ev) => {
    if (ev.type === 'error') { errors++; console.log(`  [策略异常] 队伍${ev.team} ${ev.strategy}: ${ev.message}`); }
    if (ev.type === 'roundEnd') lines.push(`R${ev.round}: ${ev.winner === null ? '平局' : '队伍' + ev.winner} (${ev.reason}, ${match.world.battleTime.toFixed(1)}s)`);
  };
  match.start();
  let steps = 0;
  const maxSteps = Math.round((CONFIG.round.timeLimit + CONFIG.round.countdown + 3.2 + 4) * 2 * 60) + 600;
  while (match.phase !== 'matchOver' && steps < maxSteps) { match.step(STEP); steps++; }
  if (match.phase !== 'matchOver') { errors++; console.log(`  !! 比赛未结束 (phase=${match.phase})`); }
  const kills = match.kills.join('/');
  console.log(`${teams} 方示例内战 → 比分 ${match.scores.join('/')} | 击杀 ${kills} | ${steps} 步`);
  for (const l of lines) console.log('   ', l);
}

for (let teams = 2; teams <= 8; teams++) await run(teams, `selftest-${teams}`);

console.log(`耗时 ${Date.now() - t0} ms`);
console.log(errors ? `发现 ${errors} 个问题 ✗` : '全部通过 ✓');
process.exit(errors ? 1 : 0);
