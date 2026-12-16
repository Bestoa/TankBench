#!/usr/bin/env node
// 跑一局看过程：不需要浏览器。打印地图、逐条 api.log、击杀、策略异常（含出错行）、回合结果与 decide 耗时。
// 写策略时用 api.log() 在关键分支打点（看到敌人 / 躲弹 / 开火 / 卡住…），然后用本脚本看它每一步在想什么——
// 这是 headless 下最快的自调试方式。要看逐帧真值和死因，用 record.mjs + analyze.mjs（见 RECORDING.md）。
//
// 用法：node strategy-kit/run.mjs <策略文件或id> [选项]
//   --vs <x>        对手（默认 example；strategies/ 里的 id 或 strategy-kit/ 里的文件名）。同一个文件也可以和自己打（各队大脑独立）
//   --teams N       阵营数 2~8（默认 2，候选为红队 = 队伍 0）
//   --rounds N      每场回合数（默认 1）
//   --seed S        地图种子（默认随机；同种子同策略可复现）
//   --team N|all    打印哪一队的 api.log 与异常（默认 0 = 候选；all = 全部）
//   --max-log N     每队最多打印多少条 log（默认 300；连续相同的消息合并为 ×n）
//   --no-map        不打印 ASCII 地图（# 钢  x 砖  . 空  数字 = 该队出生点）
//   --json          机器可读（结果、日志、异常、耗时）
// 退出码：0 正常；1 战报有错误（抛异常 / cmd 或 api 参数含非有限数 / rng 区间写反）；2 无法加载
import { Match } from '../src/engine/match.js';
import { CONFIG } from '../src/engine/config.js';
import { STEP, loadStrategySpec, resolveStrategyPath, timed, timingSummary, firstUserFrame, lineupRegistry } from './lib/eval.mjs';
import { parseArgs } from './lib/args.mjs';

const argv = process.argv.slice(2);
const { opts, files } = parseArgs(argv, { value: ['vs', 'teams', 'rounds', 'seed', 'team', 'max-log'], bool: ['json', 'no-map'] });
const opt = (name, def) => (opts[name] === undefined ? def : opts[name]);
const fileArg = files[0];
const USAGE = '用法: node strategy-kit/run.mjs <策略文件或id> [--vs 对手] [--teams N] [--rounds N] [--seed S] [--team N|all] [--max-log N] [--no-map] [--json]';
if (!fileArg) { console.log(USAGE); process.exit(2); }
const json = !!opt('json', false);
const teams = Math.min(8, Math.max(2, Math.round(Number(opt('teams', 2))) || 2));
const rounds = Math.max(1, Math.round(Number(opt('rounds', 1))) || 1);
const teamArg = String(opt('team', '0'));
const showTeam = teamArg === 'all' ? () => true : (t) => t === Number(teamArg);
const maxLog = Math.max(1, Math.round(Number(opt('max-log', 300))) || 300);
const printMap = !opt('no-map', false);
const out = json ? () => {} : console.log;

let cand, opp;
try {
  cand = timed(await loadStrategySpec(resolveStrategyPath(fileArg), { quiet: true }));   // 候选策略计时
  const vsArg = opt('vs', 'example');
  opp = await loadStrategySpec(resolveStrategyPath(vsArg === true ? 'example' : String(vsArg)), { quiet: true });
} catch (e) { console.log('加载失败：' + ((e && e.message) || e)); process.exit(2); }

// 按队伍槽位登记：候选 = 队伍 0，其余都是对手；同 id 的两份文件互不覆盖
const slotSpecs = Array.from({ length: teams }, (_, i) => (i === 0 ? cand : opp));
const { registry, ids } = lineupRegistry(slotSpecs);
const seed = String(opt('seed', null) || `run-${Math.random().toString(36).slice(2, 8)}`);
const match = new Match(() => ({ teams, strategyIds: ids, rounds, seed }), registry);

const f2 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : v);
const names = Array.from({ length: teams }, (_, i) => `${CONFIG.teams[i]}(队伍${i})`);

// ---- 日志 / 异常的合并与限流（按队伍）----
const logs = [], errors = [];
const logState = new Map();     // team → { msg, t, count }（正在累计的连续相同消息）
const errState = new Map();
const logCount = new Array(teams).fill(0);   // 每队已出现的不同消息数（用于 --max-log）
const span = (st) => (st.count > 1 ? `${st.t.toFixed(2)}→${st.tLast.toFixed(2)}` : st.t.toFixed(2));
const flushLog = (team) => { const st = logState.get(team); if (!st) return; logState.delete(team); logs.push({ t: f2(st.t), tEnd: f2(st.tLast), team, msg: st.msg, count: st.count }); out(`  [t=${span(st)}] ${names[team]} log: ${st.msg}${st.count > 1 ? `  ×${st.count}` : ''}`); };
const flushErr = (team) => { const st = errState.get(team); if (st && st.count) { errors.push({ t: f2(st.t), tEnd: f2(st.tLast), team, message: st.msg, where: st.where, count: st.count }); out(`  [t=${span(st)}] ⚠ ${names[team]} 策略异常：${st.msg}${st.count > 1 ? `  ×${st.count}` : ''}${st.where ? `\n         @ ${st.where}` : ''}`); } errState.delete(team); };
let suppressed = 0;

function asciiMap(world) {
  const rows = [];
  for (let y = 0; y < world.h; y++) {
    let s = '   ';
    for (let x = 0; x < world.w; x++) {
      const c = world.cells[y * world.w + x];
      const sp = world.tanks.find((t) => Math.floor(t.x) === x && Math.floor(t.y) === y && world.battleTime === 0);
      s += sp ? String(sp.team) : c === 2 ? '#' : c === 1 ? 'x' : '.';
    }
    rows.push(s);
  }
  return rows.join('\n');
}

const perTeam = Array.from({ length: teams }, () => ({ shots: 0, hits: 0, kills: 0, deaths: 0, wallHits: 0, errors: 0, warnEvents: 0, spinSecs: 0, spinN: 0 }));
// "打转"检测：|turn| ≥ 0.8 且 |v| < 0.6 持续 ≥ 2 秒（正常的原地转身 ≤ 1.2 秒）
const spinCur = new Array(teams).fill(0);
function trackSpin(world) {
  for (const t of world.tanks) {
    const spinning = t.alive && t.cmd && Math.abs(t.cmd.turn) >= 0.8 && Math.abs(t.speed) < 0.6;
    if (spinning) spinCur[t.team] += 6 / 60;
    else { if (spinCur[t.team] >= 2) { perTeam[t.team].spinSecs += spinCur[t.team]; perTeam[t.team].spinN++; } spinCur[t.team] = 0; }
  }
}
const mapSeeds = [];
match.onEvent = (ev) => {
  switch (ev.type) {
    case 'roundStart': {
      for (const t of match.world.tanks) { flushLog(t.team); flushErr(t.team); }
      mapSeeds.push(ev.mapSeed);
      out(`\n── 回合 ${ev.round}/${ev.rounds}  地图 ${ev.mapSeed}  ${match.world.w}×${match.world.h} ──`);
      if (printMap) out(asciiMap(match.world));
      break;
    }
    case 'battleStart': out('  [t=0.00] 开打'); break;
    case 'log': {
      if (!showTeam(ev.team)) return;
      const st = logState.get(ev.team);
      if (st && st.msg === ev.message) { st.count++; st.tLast = ev.t; return; }
      flushLog(ev.team);
      logCount[ev.team]++;
      if (logCount[ev.team] > maxLog) { suppressed++; return; }
      logState.set(ev.team, { msg: ev.message, t: ev.t, tLast: ev.t, count: 1 });
      break;
    }
    case 'error': {
      perTeam[ev.team].warnEvents++;                                    // 战报错误条数（抛异常 + cmd/api 警告）
      if (!showTeam(ev.team)) return;
      const where = firstUserFrame(ev.stack);
      const st = errState.get(ev.team);
      if (st && st.msg === ev.message) { st.count++; st.tLast = ev.t; return; }
      flushErr(ev.team);
      errState.set(ev.team, { msg: ev.message, where, t: ev.t, tLast: ev.t, count: 1 });
      break;
    }
    case 'kill':
      out(`  [t=${ev.t.toFixed(2)}] ✖ ${names[ev.killerTeam] ?? '?'} 击毁 ${names[ev.victimTeam]}  @ (${f2(ev.x)}, ${f2(ev.y)})`);
      break;
    case 'roundEnd': {
      for (const t of match.world.tanks) { flushLog(t.team); flushErr(t.team); }
      const p = perTeam;
      for (const t of match.world.tanks) { const q = p[t.team]; q.shots += t.shots; q.hits += t.hits; q.kills += t.kills; q.deaths += t.deaths; q.wallHits += t.wallHits || 0; q.errors += t.errors; }
      const w = ev.winner === null ? '平局' : `${names[ev.winner]} 胜`;
      out(`  [t=${ev.t.toFixed(2)}] 回合结束：${w}（${ev.reason}）  比分 ${ev.scores.join(' : ')}`);
      break;
    }
    case 'matchEnd':
      out(`  比赛结束：${ev.standings.map((s) => `${names[s.team]} ${s.score}胜/${s.kills}杀`).join('  ')}`);
      break;
    default: break;
  }
};

out(`策略 ${cand.id}（${cand.name}）  vs  ${opp.id}（${opp.name}）  ${teams} 方  ${rounds} 回合  seed=${seed}`);
out(`队伍：${slotSpecs.map((s, i) => `${names[i]} ${s.id}`).join(' | ')}   （只显示 ${teamArg === 'all' ? '全部队伍' : names[Number(teamArg)]} 的 log / 异常）`);
match.start();
let steps = 0;
const maxSteps = Math.round((CONFIG.round.timeLimit + CONFIG.round.countdown + 3.2 + 4) * rounds * 60) + 600;
while (match.phase !== 'matchOver' && steps < maxSteps) { match.step(STEP); steps++; if (steps % 6 === 0) trackSpin(match.world); }
for (let i = 0; i < teams; i++) if (spinCur[i] >= 2) { perTeam[i].spinSecs += spinCur[i]; perTeam[i].spinN++; }
if (match.phase !== 'matchOver') out('（比赛未在步数上限内结束）');
if (suppressed) out(`  （另有 ${suppressed} 条 log 因超出 --max-log ${maxLog} 未显示）`);

const dm = timingSummary(cand.stat);
out(`\n结果：比分 ${match.scores.join(' : ')}  击杀 ${match.kills.join(' : ')}`);
perTeam.forEach((p, i) => out(`  ${names[i]}：发射 ${p.shots} 命中 ${p.hits}${p.shots ? `（${Math.round((p.hits / p.shots) * 100)}%）` : ''}  撞墙 ${p.wallHits}  击杀 ${p.kills}  阵亡 ${p.deaths}  错误 ${p.warnEvents} 条（抛异常 ${p.errors} 次）  打转 ${p.spinSecs.toFixed(1)}s/${p.spinN} 段${p.spinSecs >= 2 ? '  ⚠ 原地打转：检查 navigate/roam 目标是否每帧在换、是否可达' : ''}`));
out(`  ${cand.id} decide 耗时：平均 ${dm.avgMs} ms，最大 ${dm.maxMs} ms（${dm.calls} 次调用）${dm.maxMs > 2 ? '  ⚠ 单次超过 2 ms，页面里会拖慢帧率' : ''}`);

const totalErrors = perTeam.reduce((a, p) => a + p.warnEvents, 0);   // 任何战报错误（含 cmd/api 警告）都算失败
if (json) {
  console.log(JSON.stringify({ id: cand.id, name: cand.name, file: cand.source, vs: opp.id, teams, rounds, seed, mapSeeds, scores: match.scores, kills: match.kills, teams: perTeam, decideMs: dm, logs, errors, finished: match.phase === 'matchOver' }));
}
process.exit(totalErrors ? 1 : 0);
