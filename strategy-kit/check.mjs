#!/usr/bin/env node
// 策略标准检查 + 评估打分（见同目录 STRATEGY_STANDARD.md / TRAINING.md）。
//
// 用法：node strategy-kit/check.mjs <策略文件或id> [选项]
//   --level usable|good|excellent   目标等级（默认 good = 良好）
//   --quick                         每个对手只打 3 场（冒烟，结论不作数）
//   --games N                       每个对手的场次数（默认 20）
//   --seed <基串>                   地图种子基串（默认 standard）；训练迭代建议用 --seed dev，见 TRAINING.md
//   --teams N                       N ≥ 3 时按 N 方混战标准：候选 + N-1 个对手同场、轮换出生位；score = 100×(N−平均名次)/(N−1)（随机 = 50）
//                                   默认对手为官方三策略；阈值：可用 ≥ 45 / 良好 ≥ 55 / 优秀 ≥ 65（官方基线 example ≈ 40、demo-attack ≈ 54~59、demo-defense ≈ 49~54）
//   --vs a,b,…                      自定义对手（训练用）：策略 id / 文件 / strategy-kit 里的文件，逗号分隔；
//                                   1v1 = 对每个对手各打 N 场，score = 胜率等权平均；--teams N 时需正好 N-1 个。
//                                   ⚠ 这种分数不评级、不与标准分可比（阈值按官方三策略标定）；定级请去掉 --vs
//   --json                          只输出机器可读的 JSON（含 score 0~100）
//   --verbose                       人类可读模式下再打印每场比分（#n 比分，T 表示含超时回合）
//   --log                           把本次结果追加到 history/<id>.jsonl，并报告与历史最佳的差值（自定义对手单独记录，不与标准分混比）
//   --install [--force]             达到「可用」后把文件复制到 ../strategies/<id>.js（只看标准检查；--vs 下不安装）
// 退出码：0 达到目标等级（--vs：合规且无异常）；1 未达到或有策略错误（抛异常 / cmd 或 api 参数含非有限数）；2 文件无法加载或用法错误
import { existsSync, copyFileSync, mkdirSync, readFileSync, appendFileSync } from 'node:fs';
import { resolve, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { parseArgs, parseVs } from './lib/args.mjs';
import { evaluate, resolveStrategyPath, loadStrategySpec, LEVELS, LEVEL_NAMES, KIT_DIR, ROOT, T_MELEE, errSummary } from './lib/eval.mjs';

const USAGE = '用法: node strategy-kit/check.mjs <策略文件或id> [--level usable|good|excellent] [--quick] [--games N] [--seed 基串] [--teams N] [--vs a,b,…] [--json] [--verbose] [--log] [--install [--force]]';
const { opts, files } = parseArgs(process.argv.slice(2), { value: ['level', 'games', 'seed', 'teams', 'vs'], bool: ['quick', 'json', 'verbose', 'log', 'install', 'force'] });
const opt = (name, def) => (opts[name] === undefined ? def : opts[name]);
const fileArg = files[0];
const json = !!opt('json', false);
if (!fileArg) { console.log(USAGE); process.exit(2); }
const targetLevel = LEVELS[opt('level', 'good')] ?? 2;
const games = opt('quick', false) ? 3 : (Math.round(Number(opt('games', 20))) || 20);
const seed = String(opt('seed', 'standard'));
const teams = opt('teams', false) ? Math.min(8, Math.max(2, Math.round(Number(opt('teams', 4))) || 4)) : 2;
const vs = parseVs(opt('vs', null));
if (opt('vs', null) && !vs) { console.log('--vs 需要至少一个对手（逗号分隔的策略 id 或文件）\n' + USAGE); process.exit(2); }
if (vs && teams >= 3 && vs.length !== teams - 1) { console.log(`--teams ${teams} 的混战需要正好 ${teams - 1} 个对手（--vs 逗号分隔），收到 ${vs.length} 个\n` + USAGE); process.exit(2); }
const doInstall = !!opt('install', false);
const t0 = Date.now();
const OK = '✔', NO = '✘', SKIP = '—';
const pct = (x) => `${Math.round(x * 100)}%`;

// 引擎会把策略异常打到 console.error；这里收集样例，避免长测试刷屏
const errorSamples = new Set();
const origError = console.error;
console.error = (...args) => { errorSamples.add(args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : String(a))).join(' ').replace(/\s+/g, ' ').slice(0, 160)); };
process.on('exit', () => { console.error = origError; });

let exitCode = 1;
try {
  const abs = resolveStrategyPath(fileArg);
  const cand = await loadStrategySpec(abs, { quiet: true });
  const verbose = !!opt('verbose', false);
  const res = await evaluate(cand, { games, seed, verbose, teams, vs });
  const custom = !!res.vs;
  res.elapsedMs = Date.now() - t0;
  // res.errorSamples 由 lib/eval.mjs 从 error 事件收集（含策略文件里的出错行）
  res.targetLevel = targetLevel;
  res.reached = custom ? (res.compliant && !res.exceptions) : res.level >= targetLevel;

  // --log：历史记录与最佳
  if (opt('log', false)) {
    const dir = resolve(KIT_DIR, 'history');
    mkdirSync(dir, { recursive: true });
    const path = resolve(dir, `${res.id}.jsonl`);
    const code = readFileSync(abs, 'utf8');
    const entry = {
      ts: new Date().toISOString(), score: res.score, level: res.level, games, seed, teams: res.teams ?? 2, vs: res.vs,
      wins: Object.fromEntries(Object.entries(res.results).map(([k, v]) => [k, v.wins])),
      draws: Object.fromEntries(Object.entries(res.results).map(([k, v]) => [k, v.draws])),
      hash: createHash('sha1').update(code).digest('hex').slice(0, 10), file: basename(abs),
    };
    const prev = existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];
    const vsKey = JSON.stringify(res.vs ?? null);
    const sameSeed = prev.filter((e) => e.seed === seed && e.games === games && (e.teams ?? 2) === (res.teams ?? 2) && JSON.stringify(e.vs ?? null) === vsKey);   // 1v1 / 混战 / 每组自定义对手分开比
    const best = sameSeed.reduce((b, e) => (e.score > (b?.score ?? -1) ? e : b), null);
    entry.best = !best || entry.score > best.score;
    appendFileSync(path, JSON.stringify(entry) + '\n');
    res.history = { count: sameSeed.length + 1, best: best ? best.score : null, delta: best ? Math.round((entry.score - best.score) * 10) / 10 : null, isBest: entry.best, isTie: !!best && !entry.best && entry.score === best.score };
  }

  if (json) {
    console.log(JSON.stringify(res));
    exitCode = res.reached ? 0 : 1;   // 异常/未达标都是 1；只有文件加载失败（走 catch）才是 2
  } else {
    console.log(`策略标准检查  ${basename(abs)}  (${res.teams >= 3 ? `${res.teams} 方混战` : '1v1'}；${custom ? `自定义对手 ${res.vs.join(', ')}` : '对手为官方三策略'}；种子=${seed}${games < 20 ? `，每场数仅 ${games}，只用于冒烟` : ''})`);
    console.log(`  id="${res.id}"  name="${res.name}"${cand.description ? '  — ' + cand.description : ''}`);
    if (!res.compliant) {
      console.log(`${NO} L0 合规    未通过：`);
      for (const p of res.problems) console.log('     - ' + p);
      if (res.errorSamples.length) console.log('策略异常样例（最多 3 条）：\n  ' + res.errorSamples.join('\n  '));
      console.log(`结论：不合规（L0）。耗时 ${Math.round(res.elapsedMs / 1000)}s`);
      exitCode = 1;
    } else {
      console.log(`${OK} L0 合规    结构 / 零 import / 禁用项 / 试运行 均通过`);
      const dm = res.decideMs;
      if (res.teams >= 3) {
        const m = res.melee, n = m.rounds;
        console.log(`  混战 ${m.teams} 方（本策略 + ${m.lineup.slice(1).join(' + ')}），${games} 场×${m.rounds / games} 回合，轮换出生位`);
        console.log(`  夺冠 ${m.wins}/${n}  平 ${m.draws}  前二 ${m.top2}/${n} (${pct(m.top2Rate)})  平均名次 ${m.avgRank}  存活 ${pct(m.survivalRate)}  击杀/阵亡 ${m.kills}/${m.deaths}  命中率 ${pct(m.accuracy)}  超时回合 ${m.timeouts}/${n}`);
        if (!custom) console.log(`  混战分 ${res.score} / 100（= 100×(${m.teams}−平均名次)/${m.teams - 1}；随机 ≈ 50；官方基线 example ≈ 40、demo-attack ≈ 54~59、demo-defense ≈ 49~54）`);
      } else {
        const r = res.results, list = Object.values(r), w = Math.max(12, ...list.map((o) => o.opp.length));
        for (const o of list) console.log(`  对手 ${o.opp.padEnd(w)} ${String(o.games).padStart(2)} 场：胜 ${o.wins}  平 ${o.draws}  负 ${o.losses}  异常 ${o.exceptionCount} 次  超时回合 ${o.timeouts}/${o.rounds}  击杀 ${o.kills}  命中率 ${pct(o.accuracy)}`);
      }
      console.log(`  decide 耗时  平均 ${dm.avgMs} ms，最大 ${dm.maxMs} ms（${dm.calls} 次调用）${dm.maxMs > 2 ? '  ⚠ 单次超过 2 ms，页面里会拖慢帧率：减少每步寻路 / 遍历' : ''}`);
      if (verbose && res.teams >= 3) console.log('    逐场名次：' + res.melee.perGame.map((g) => `#${g.i + 1}[位${g.slot}] ${g.ranks.join('/')}`).join('  '));
      if (verbose && res.teams < 3) { for (const o of Object.values(res.results)) console.log(`    ${o.opp} 逐场：` + o.perGame.map((g) => `#${g.i + 1} ${g.score}${g.timeouts ? 'T' : ''}`).join('  ')); }
      if (res.exceptions) {
        console.log(`${NO} 策略错误    ${errSummary(res.warnEvents, res.exceptionCount)}——必须修复，分数不计`);
        if (res.errorSamples.length) console.log('异常样例（最多 3 条）：\n  ' + res.errorSamples.join('\n  '));
        console.log(`结论：策略错误（异常或参数警告）。耗时 ${Math.round(res.elapsedMs / 1000)}s`);
        exitCode = 1;
      } else {
      if (custom) {
        const n = res.teams >= 3 ? res.melee.rounds : games * Object.keys(res.results).length;
        console.log(`${OK} 合规无异常  ${res.teams >= 3 ? `${res.teams} 方混战 ${n} 回合，混战分 ${res.score}（名次制，随机 ≈ 50）` : `对 ${Object.keys(res.results).length} 个对手各 ${games} 场，分数 ${res.score} = 各对手胜率的等权平均（平局记半胜）`}`);
        console.log(`  ${SKIP} 不评级      阈值按官方三策略标定，自定义对手下不评定等级、分数不与标准分可比；定级请去掉 --vs 再跑一次`);
      } else if (res.teams >= 3) {
        const l1pass = res.score >= T_MELEE.l1 && res.timeoutRate <= T_MELEE.timeoutRate;
        console.log(`${l1pass ? OK : NO} L1 可用    混战分 ≥ ${T_MELEE.l1}（不低于 example/demo-attack 基线）；异常 ${res.exceptions}（需 0）；超时 ${pct(res.timeoutRate)}（需 ≤ ${pct(T_MELEE.timeoutRate)}）`);
        const l2pass = l1pass && res.score >= T_MELEE.l2;
        if (l1pass) console.log(`${l2pass ? OK : NO} L2 良好    混战分 ≥ ${T_MELEE.l2}（明显强于 example/demo-attack）`);
        else console.log(`${SKIP} L2 良好    前置等级未通过，跳过`);
        const l3pass = l2pass && res.score >= T_MELEE.l3;
        if (l2pass) console.log(`${l3pass ? OK : NO} L3 优秀    混战分 ≥ ${T_MELEE.l3}（超过所有官方策略 ≈ 40~59）`);
        else console.log(`${SKIP} L3 优秀    前置等级未通过，跳过`);
        console.log(`  混战分 ${res.score} / 100（1v1 分是另一个目标，两个都过「良好」才算真正的良好，见 STRATEGY_STANDARD.md）`);
      } else {
      const r = res.results, ex = r.example, at = r['demo-attack'], df = r['demo-defense'];
      const totalTimeouts = ex.timeouts + at.timeouts + df.timeouts, totalRounds = ex.rounds + at.rounds + df.rounds;
      const l1pass = ex.wins >= res.needs.l1ex && res.timeoutRate <= 0.3;
      console.log(`${l1pass ? OK : NO} L1 可用    对 example 胜 ${ex.wins}/${games}（需 ≥ ${res.needs.l1ex}，即 35%）；异常 ${res.exceptions}（需 0）；超时 ${totalTimeouts}/${totalRounds} = ${pct(res.timeoutRate)}（需 ≤ 30%）`);
      const l2pass = l1pass && ex.wins >= res.needs.l2ex && at.wins >= res.needs.l2demo && df.wins >= res.needs.l2demo;
      if (l1pass) console.log(`${l2pass ? OK : NO} L2 良好    example ${ex.wins}/${res.needs.l2ex}(55%)  demo-attack ${at.wins}/${res.needs.l2demo}(45%)  demo-defense ${df.wins}/${res.needs.l2demo}(45%)`);
      else console.log(`${SKIP} L2 良好    前置等级未通过，跳过`);
      const l3pass = l2pass && ex.wins >= res.needs.l3 && at.wins >= res.needs.l3 && df.wins >= res.needs.l3;
      if (l2pass) console.log(`${l3pass ? OK : NO} L3 优秀    example ${ex.wins}/${res.needs.l3}  demo-attack ${at.wins}/${res.needs.l3}  demo-defense ${df.wins}/${res.needs.l3}（各需 ≥ 60%）`);
      else console.log(`${SKIP} L3 优秀    前置等级未通过，跳过`);
      console.log(`  分数 ${res.score} / 100（0.4×对示例 + 0.3×对进攻 + 0.3×对防守 的胜率，平局记半胜）`);
      }
      if (res.history) {
        const h = res.history;
        console.log(`  历史（seed=${seed}, ${games} 场${custom ? `, 对手 ${res.vs.join(',')}` : ''}）：第 ${h.count} 次；历史最佳 ${h.best ?? '—'}` + (h.delta !== null ? `；本次 ${h.delta >= 0 ? '+' : ''}${h.delta}` : '') + (h.isBest ? '  ★ 新最佳' : h.isTie ? '  ＝ 持平最佳' : ''));
      }
      const verdict = custom ? '合规、无异常（自定义对手，不评级）' : res.level === 0 ? '合规但未达「可用」' : `${LEVEL_NAMES[res.level]}（L${res.level}）`;
      console.log(`结论：${verdict}。${custom ? '目标：无异常' : `目标「${LEVEL_NAMES[targetLevel]}」${res.reached ? '已达到 ✓' : '未达到 ✗'}`}。耗时 ${Math.round(res.elapsedMs / 1000)}s`);
      exitCode = res.reached ? 0 : 1;
      }

      if (doInstall) {
        if (custom) console.log('未安装：--install 以标准检查（不带 --vs）达到「可用」为准');
        else if (res.level >= 1) {
          const dest = resolve(ROOT, 'strategies', `${res.id}.js`);
          if (existsSync(dest) && !opt('force', false)) console.log(`未安装：${dest} 已存在（加 --force 覆盖）`);
          else { copyFileSync(abs, dest); console.log(`已安装到 ${dest}（npm start 后刷新页面即可选用）`); }
        }
      }
    }
  }
} catch (e) {
  if (json) console.log(JSON.stringify({ error: (e && e.message) || String(e) }));
  else console.log('无法加载策略：' + ((e && e.message) || e));
  exitCode = 2;
}
process.exit(exitCode);
