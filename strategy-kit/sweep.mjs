#!/usr/bin/env node
// 参数扫描 + 并行评估：对声明了 params 字段的策略，在同一组地图种子下评估多组参数变体，按 score 排名。
// 不改源码、不落盘：每个变体 = { ...spec, params: { ...spec.params, ...覆盖 } }，直接交给 Match 跑；
// 子进程并行（--jobs），每个变体与 check.mjs 同口径（lib/eval.mjs 的 evaluate：3 个官方对手 × N 场 × 3 回合）。
//
// 用法：node strategy-kit/sweep.mjs <策略文件或id> --variants '{"名": {"参数": 值}, ...}' [--games 10] [--seed dev] [--jobs N] [--json]
//       node strategy-kit/sweep.mjs <策略文件或id> --list-keys
//   --variants   {"变体名": {"参数": 值, ...}, ...}，也可写 @file.json；"{}" 表示不覆盖（当基线）
//   --list-keys  打印该策略声明的 params（默认值）后退出
//   --games N    每个对手的场次数（默认 10，与 check.mjs 迭代口径一致）
//   --seed S     地图种子基串（默认 dev）；所有变体同种子同场次 → 差异只来自参数
//   --teams N    N ≥ 3 时按混战标准评估（候选 + 三个官方策略同场，轮换出生位，score = 100×(N−平均名次)/(N−1)），见 STRATEGY_STANDARD.md
//   --jobs N     并行子进程数（默认 CPU 数 - 1，上限 8）
//   --json       机器可读：[{name, overrides, params, score, level, levelName, results, decideMs, ...}]
// 退出码：0 完成；1 有变体不合规 / 未知参数（其余照常评估）；2 用法错误
// 策略侧要求：模块导出 params 字段，create(api, params) 用 { ...默认值, ...params } 合并（规范第 4.4 节）。
// 提醒：score 噪声 10 场约 ±9、20 场约 ±6（TRAINING.md 第 3 节）；差值小于噪声别下结论。
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { evaluate, loadStrategySpec, resolveStrategyPath } from './lib/eval.mjs';

const argv = process.argv.slice(2);
const fileArg = argv.find((a) => !a.startsWith('--'));
const opt = (name, def) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[i + 1] : (i >= 0 ? true : def); };
const SELF = fileURLToPath(import.meta.url);
const USAGE = `用法: node strategy-kit/sweep.mjs <策略文件或id> --variants '{"名":{"参数":值}}' [--games 10] [--seed dev] [--jobs N] [--json]
      node strategy-kit/sweep.mjs <策略文件或id> --list-keys`;
if (!fileArg) { console.log(USAGE); process.exit(2); }

// ── worker：评估一个变体，输出一行 JSON ─────────────────────────────
if (opt('worker', false)) {
  const overrides = JSON.parse(String(opt('variant', '{}')));
  const name = String(opt('name', 'base'));
  try {
    const spec = await loadStrategySpec(resolveStrategyPath(fileArg), { quiet: true });
    const id = `${spec.id}-${name}`.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 32);
    const variant = { ...spec, id, name: `${spec.name}·${name}`, params: { ...(spec.params ?? {}), ...overrides } };
    const res = await evaluate(variant, { games: Number(opt('games', 10)), seed: String(opt('seed', 'dev')), teams: Number(opt('teams', 2)) });
    console.log(JSON.stringify({ name, overrides, params: variant.params, teams: res.teams ?? 2, score: res.score, level: res.level, levelName: res.levelName, compliant: res.compliant, exceptions: res.exceptionCount, problems: res.problems, errorSamples: res.errorSamples, results: res.results, melee: res.melee, decideMs: res.decideMs, timeoutRate: res.timeoutRate }));
  } catch (e) {
    console.log(JSON.stringify({ name, overrides, error: (e && e.message) || String(e) }));
  }
  process.exit(0);
}

// ── 主进程 ───────────────────────────────────────────────────────────
let spec;
try { spec = await loadStrategySpec(resolveStrategyPath(fileArg), { quiet: true }); }
catch (e) { console.log('加载失败：' + ((e && e.message) || e)); process.exit(2); }
const baseParams = spec.params ?? {};

if (opt('list-keys', false)) {
  console.log(`${spec.id}（${spec.name}）声明的 params：`);
  console.log(JSON.stringify(baseParams, null, 2));
  if (!Object.keys(baseParams).length) console.log('（为空：该策略没有导出 params 字段，只能当基线评估；规范第 4.4 节说明了怎么加）');
  process.exit(0);
}

let variantsArg = String(opt('variants', '') ?? '');
if (variantsArg.startsWith('@')) variantsArg = readFileSync(resolve(variantsArg.slice(1)), 'utf8');
let variants;
try { variants = JSON.parse(variantsArg || '{}'); } catch (e) { console.log('--variants 不是合法 JSON：' + e.message + '\n' + USAGE); process.exit(2); }
const entries = Object.entries(variants);
if (!entries.length) { console.log('没有变体。' + USAGE); process.exit(2); }
const games = Math.max(1, Math.round(Number(opt('games', 10))) || 10);
const seed = String(opt('seed', 'dev'));
const jobs = Math.max(1, Math.min(8, Number(opt('jobs', Math.max(1, (os.cpus?.().length || 2) - 1))) || 1));
const teams = opt('teams', false) ? Math.min(8, Math.max(3, Math.round(Number(opt('teams', 4))) || 4)) : 2;
const json = argv.includes('--json');
const print = json ? () => {} : console.log;

// 未知参数直接报错，不浪费 60 场
const bad = [];
for (const [name, ov] of entries) {
  if (!ov || typeof ov !== 'object' || Array.isArray(ov)) { bad.push({ name, error: '变体必须是对象 {"参数": 值}' }); continue; }
  for (const k of Object.keys(ov)) if (!(k in baseParams)) bad.push({ name, error: `未知参数 "${k}"（可用：${Object.keys(baseParams).join(', ') || '无——策略没有导出 params'}）` });
}
const todo = entries.filter(([n]) => !bad.some((b) => b.name === n));

// ── 进程池 ───────────────────────────────────────────────────────────
const results = [...bad];
let next = 0;
const t0 = Date.now();
async function runOne(name, overrides) {
  const r = await new Promise((done) => {
    const child = spawn(process.execPath, [SELF, fileArg, '--worker', '--name', name, '--variant', JSON.stringify(overrides), '--games', String(games), '--seed', seed, '--teams', String(teams)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', () => {});
    child.on('close', () => { try { done(JSON.parse(out.trim().split('\n').pop())); } catch { done({ name, overrides, error: '子进程无输出' }); } });
  });
  results.push(r);
}
await Promise.all(Array.from({ length: Math.min(jobs, todo.length) }, async () => {
  while (next < todo.length) { const [n, o] = todo[next++]; await runOne(n, o); }
}));

// ── 排名表 ───────────────────────────────────────────────────────────
const rows = results.filter((r) => !r.error).sort((a, b) => b.score - a.score);
const errs = results.filter((r) => r.error);
const base = rows.find((r) => !Object.keys(r.overrides).length);
const wdl = (r) => (r ? `${String(r.wins).padStart(2)}-${r.draws}-${String(r.losses).padStart(2)}` : '  —  ');
const acc = (r) => (r && r.shots ? Math.round((r.hits / r.shots) * 100) + '%' : '—');
const melee = teams >= 3;
print(`参数扫描  ${spec.id}（${spec.name}）  ${melee ? `${teams} 方混战（+ 三个官方策略，轮换出生位）` : '1v1'}  种子=${seed}  ${melee ? `${games} 场×3 回合` : `每对手 ${games} 场×3 回合`}  并行 ${Math.min(jobs, Math.max(1, todo.length))}  （${melee ? `score = 100×(${teams}−平均名次)/${teams - 1}，随机 ≈ 50` : 'score = 0.4×示例 + 0.3×进攻 + 0.3×防守'}）`);
if (melee) print('  变体（覆盖的参数）                                      score   Δ基线  等级   夺冠率  前二率  均名次  存活率  击杀/阵亡  命中率  超时   decide最大ms');
else print('  变体（覆盖的参数）                                      score   Δ基线  等级   示例W-D-L 进攻W-D-L 防守W-D-L  命中率(例/攻/防)  超时  击杀/阵亡  decide最大ms');
for (const r of rows) {
  const label = `${r === rows[0] ? '★ ' : ''}${r.name}${Object.keys(r.overrides).length ? ' ' + JSON.stringify(r.overrides) : '（基线）'}`.slice(0, 56).padEnd(56);
  const delta = base && r !== base ? `${r.score - base.score >= 0 ? '+' : ''}${Math.round((r.score - base.score) * 10) / 10}` : (r === base ? '  0' : '  —');
  let body;
  if (melee) {
    const m = r.melee || {};
    body = `${String(Math.round((m.winRate || 0) * 100)).padStart(4)}%  ${String(Math.round((m.top2Rate || 0) * 100)).padStart(4)}%  ${String(m.avgRank ?? '—').padStart(5)}  ${String(Math.round((m.survivalRate || 0) * 100)).padStart(4)}%   ${String(m.kills || 0).padStart(4)}/${String(m.deaths || 0).padStart(3)}    ${acc(m).padStart(3)}   ${String(Math.round((m.timeoutRate || 0) * 100)).padStart(3)}%`;
  } else {
    const rs = r.results || {}, ex = rs.example, at = rs['demo-attack'], df = rs['demo-defense'];
    const to = (ex?.timeouts || 0) + (at?.timeouts || 0) + (df?.timeouts || 0);
    const kills = (ex?.kills || 0) + (at?.kills || 0) + (df?.kills || 0), deaths = (ex?.deaths || 0) + (at?.deaths || 0) + (df?.deaths || 0);
    body = `${wdl(ex)}     ${wdl(at)}      ${wdl(df)}      ${acc(ex).padStart(3)}/${acc(at).padStart(3)}/${acc(df).padStart(3)}      ${String(to).padStart(3)}   ${String(kills).padStart(3)}/${String(deaths).padStart(3)}`;
  }
  print(`  ${label}  ${String(r.score).padStart(5)}  ${delta.padStart(6)}  ${(r.compliant ? r.levelName : '不合规').padEnd(5)}  ${body}      ${r.decideMs ? r.decideMs.maxMs : '—'}${r.exceptions ? `  ⚠异常 ${r.exceptions}` : ''}`);
  if (r.exceptions && r.errorSamples?.length) print('      ' + r.errorSamples.join('\n      '));
  if (!r.compliant) for (const p of r.problems || []) print('      ✘ ' + p);
}
for (const e of errs) print(`  ✘ ${e.name} ${JSON.stringify(e.overrides ?? {})}：${e.error}`);
print(`  耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s；噪声参考：1v1 10 场 ±9、20 场 ±6 分；混战 20 场约 ±3~5 分；Δ 小于噪声不算差异；最优变体的值写回 params 即可固定。`);
if (json) console.log(JSON.stringify(rows));
process.exit(errs.length || rows.some((r) => !r.compliant) ? 1 : 0);
