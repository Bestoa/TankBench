#!/usr/bin/env node
// 锦标赛（headless）：自动找出当前所有策略 → 1v1 两两循环赛（每对 N 局）→ 取前 K 名跑 K 方混战（N 局），
// 输出每一方的夺冠 / 前二 / 平均名次 / 存活 / 击杀 / 阵亡 / K/D / 命中率。全程并行，不需要浏览器。
//
// 策略来源：strategies/*.js（官方 + 已安装）+ third-party/*.js（第三方）+ 命令行额外给出的文件或目录。
// 用法：node tools/tournament.mjs [--games 100] [--seed tour] [--top 4] [--jobs N] [--only] [--json] [策略文件或目录…]
//   --only      不自动发现，只用命令行给出的策略文件（至少 3 个）
//   --games N   每对 1v1 的局数，也是混战的局数（默认 100；每局 3 回合）
//   --seed S    地图种子基串（默认 random：每次随机一个并打印在第一行，想复现就把它记下来）；给固定值则同种子同策略可复现
//   --top K     取 1v1 排名前 K 名进混战（默认 4，也是混战的阵营数；至少 3）
//   --jobs N    并行子进程数（默认 CPU 数 − 1，上限 8）
//   --json      只输出机器可读 JSON
// 耗时参考：7 个策略、100 局：1v1 21 对约 14 分钟 CPU，8 并行约 2 分钟；混战 100 局约 40 秒 CPU。
import { spawn } from 'node:child_process';
import { readdirSync, existsSync, statSync } from 'node:fs';
import { resolve, dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { Match } from '../src/engine/match.js';
import { CONFIG, STEP } from '../src/engine/config.js';
import { duel, loadStrategySpec, lineupRegistry } from '../strategy-kit/lib/eval.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SELF = fileURLToPath(import.meta.url);
const argv = process.argv.slice(2);
const VALUE = ['games', 'seed', 'top', 'jobs', 'role', 'spec', 'from', 'count'];
const opts = {}, inputs = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith('--')) { const k = a.slice(2); if (VALUE.includes(k) && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) opts[k] = argv[++i]; else opts[k] = true; }
  else inputs.push(a);
}
const json = !!opts.json;

// ── worker：一个子任务，输出一行 JSON ──────────────────────────────────
if (opts.role === 'duel') {
  // 参数：--spec <a路径> <b路径> --games N --seed S   → 两策略对打 N 局
  const [pa, pb] = JSON.parse(String(opts.spec));
  const a = await loadStrategySpec(pa, { quiet: true }), b = await loadStrategySpec(pb, { quiet: true });
  console.log(JSON.stringify(await duel(a, b, { games: Number(opts.games), seed: String(opts.seed) })));
  process.exit(0);
}
if (opts.role === 'melee') {
  // 参数：--spec <K 个路径> --from g0 --count n --seed S   → 跑第 [g0, g0+n) 局，输出每个槽位的累计数据
  const paths = JSON.parse(String(opts.spec));
  const specs = [];
  for (const p of paths) specs.push(await loadStrategySpec(p, { quiet: true }));
  console.log(JSON.stringify(await meleeChunk(specs, Number(opts.from), Number(opts.count), String(opts.seed))));
  process.exit(0);
}

// ── 主进程 ───────────────────────────────────────────────────────────
const games = Math.max(1, Math.round(Number(opts.games) || 100));
const seed = !opts.seed || opts.seed === 'random' ? `r-${Math.random().toString(36).slice(2, 8)}` : String(opts.seed);
const top = Math.max(3, Math.round(Number(opts.top) || 4));
const jobs = Math.max(1, Math.min(8, Number(opts.jobs) || Math.max(1, (os.cpus?.().length || 2) - 1)));
const print = json ? () => {} : console.log;
const t0 = Date.now();
const USAGE = '用法: node tools/tournament.mjs [--games 100] [--seed random|任意字符串] [--top 4] [--jobs N] [--only] [--json] [策略文件或目录…]';

/** 发现策略文件：strategies/ + third-party/ + 额外参数（文件或目录） */
function discover() {
  const files = [];
  const addDir = (dir) => { const abs = resolve(ROOT, dir); if (existsSync(abs)) for (const f of readdirSync(abs).filter((x) => x.endsWith('.js')).sort()) files.push(join(abs, f)); };
  if (!opts.only) { addDir('strategies'); addDir('third-party'); }
  for (const a of inputs) {
    const abs = resolve(a);
    if (existsSync(abs) && statSync(abs).isDirectory()) for (const f of readdirSync(abs).filter((x) => x.endsWith('.js')).sort()) files.push(join(abs, f));
    else if (existsSync(abs)) files.push(abs);
    else { console.log(`找不到：${a}\n${USAGE}`); process.exit(2); }
  }
  return files;
}

const strategies = [];
const failed = [];
for (const f of discover()) {
  try { const s = await loadStrategySpec(f, { quiet: true }); strategies.push({ spec: s, file: f, label: s.name }); }
  catch (e) { failed.push(`${f}：${(e && e.message) || e}`); }
}
if (strategies.length < 3) { console.log(`至少需要 3 个可加载的策略（含官方三策略），当前 ${strategies.length}${failed.length ? '\n  ✘ ' + failed.join('\n  ✘ ') : ''}`); process.exit(2); }
// 同名（显示名）的加 id 区分
const nameCount = new Map();
for (const s of strategies) nameCount.set(s.label, (nameCount.get(s.label) || 0) + 1);
for (const s of strategies) if (nameCount.get(s.label) > 1) s.label = `${s.spec.name} (${s.spec.id})`;

/** 子进程池 */
async function pool(tasks) {
  const results = new Array(tasks.length);
  let next = 0, done = 0;
  const runOne = async () => {
    while (next < tasks.length) {
      const i = next++;
      const t = tasks[i];
      results[i] = await new Promise((doneJob) => {
        const child = spawn(process.execPath, [SELF, ...t.args], { stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        child.stdout.on('data', (d) => { out += d; });
        child.stderr.on('data', () => {});
        child.on('close', () => { try { doneJob(JSON.parse(out.trim().split('\n').pop())); } catch { doneJob({ error: '子进程无输出' }); } });
      });
      done++;
      if (!json && process.stderr.isTTY) process.stderr.write(`\r  进度 ${done}/${tasks.length}`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobs, tasks.length) }, runOne));
  if (!json && tasks.length && process.stderr.isTTY) process.stderr.write('\r' + ' '.repeat(24) + '\r');
  return results;
}
const duelArgs = (pa, pb, g, s) => ['--role', 'duel', '--spec', JSON.stringify([pa, pb]), '--games', String(g), '--seed', s];
const meleeArgs = (paths, from, count, s) => ['--role', 'melee', '--spec', JSON.stringify(paths), '--from', String(from), '--count', String(count), '--seed', s];
const pct = (x) => `${Math.round(x * 100)}%`;
const kd = (k, d) => (d ? (k / d).toFixed(2) : String(k));
const dw = (s) => [...s].reduce((n, ch) => n + (ch.codePointAt(0) > 0x2e7f ? 2 : 1), 0);
const pad = (s, width) => s + ' '.repeat(Math.max(0, width - dw(s)));
const padl = (s, width) => ' '.repeat(Math.max(0, width - dw(s))) + s;
const sec = () => ((Date.now() - t0) / 1000).toFixed(0) + 's';

// ── 阶段 1：1v1 两两循环赛 ────────────────────────────────────────────
const n = strategies.length;
const pairs = [];
for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) pairs.push([i, j]);
const CHUNK = 25;                                            // 每个子任务最多 25 局，便于并行分摊
print(`锦标赛  ${n} 个策略  种子=${seed}  并行 ${jobs}  （${sec()}）`);
print(`  ${strategies.map((s) => s.label).join('、')}`);
for (const f of failed) print(`  ✘ 无法加载：${f}`);
print(`\n=== 阶段 1：1v1 循环赛  ${pairs.length} 对 × ${games} 局 × 3 回合，逐场轮换红蓝方 ===`);
const tasks = [];
for (const [i, j] of pairs) for (let from = 0; from < games; from += CHUNK) tasks.push({ i, j, from, count: Math.min(CHUNK, games - from) });
const duelResults = await pool(tasks.map((t) => ({ args: duelArgs(strategies[t.i].file, strategies[t.j].file, t.count, `${seed}-${t.i}-${t.j}-${t.from}`) })));
// 汇总：win[i][j] = i 对 j 的胜率（平局记半胜）；kills[i][j] = i 对 j 的总击杀
const win = Array.from({ length: n }, () => new Array(n).fill(null));
const kills = Array.from({ length: n }, () => new Array(n).fill(0));
const W = new Array(n).fill(0), D = new Array(n).fill(0), L = new Array(n).fill(0), K = new Array(n).fill(0), DE = new Array(n).fill(0), TO = new Array(n).fill(0), EX = new Array(n).fill(0);
const acc = Array.from({ length: n }, () => new Array(n).fill(null));   // [wins, draws, losses] i 对 j
tasks.forEach((t, k) => {
  const r = duelResults[k];
  if (!r || r.error) return;
  acc[t.i][t.j] = acc[t.i][t.j] || [0, 0, 0];
  acc[t.i][t.j][0] += r.winsA; acc[t.i][t.j][1] += r.draws; acc[t.i][t.j][2] += r.winsB;
  kills[t.i][t.j] += r.killsA; kills[t.j][t.i] += r.killsB;
  W[t.i] += r.winsA; D[t.i] += r.draws; L[t.i] += r.winsB; K[t.i] += r.killsA; DE[t.i] += r.killsB; TO[t.i] += r.timeouts; EX[t.i] += r.exceptionsA;
  W[t.j] += r.winsB; D[t.j] += r.draws; L[t.j] += r.winsA; K[t.j] += r.killsB; DE[t.j] += r.killsA; TO[t.j] += r.timeouts; EX[t.j] += r.exceptionsB;
});
const wdl = (i, j) => (i < j ? acc[i][j] : acc[j][i] ? [acc[j][i][2], acc[j][i][1], acc[j][i][0]] : null);   // i 对 j 的 [W, D, L]
for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (i !== j && wdl(i, j)) win[i][j] = (wdl(i, j)[0] + 0.5 * wdl(i, j)[1]) / games;
const cut = (s, maxCols) => { let out = '', w = 0; for (const ch of s) { const c = ch.codePointAt(0) > 0x2e7f ? 2 : 1; if (w + c > maxCols - 1) return out + '…'; out += ch; w += c; } return out; };
const avg = strategies.map((_, i) => { let s = 0, c = 0; for (let j = 0; j < n; j++) if (win[i][j] !== null) { s += win[i][j]; c++; } return c ? s / c : 0; });
const order = strategies.map((_, i) => i).sort((a, b) => avg[b] - avg[a] || (K[b] - DE[b]) - (K[a] - DE[a]));
const wlab = Math.max(12, ...strategies.map((s) => dw(s.label)));
print(`\n两两胜率（行 对 列，平局记半胜；括号内 W-D-L）：`);
print(`${pad('', wlab)}平均   ${order.map((j) => pad(cut(strategies[j].label, 13), 14)).join('')}`);
for (const i of order) {
  const row = order.filter((j) => j !== i).map((j) => { const a = wdl(i, j); return pad(`${pct(win[i][j])} (${a[0]}-${a[1]}-${a[2]})`, 14); });
  print(`${pad(strategies[i].label, wlab)}${padl(pct(avg[i]), 5)}   ${row.join('')}`);
}
print(`\n排名（平均胜率）：`);
print(`  #   平均胜率   W-D-L          击杀/阵亡   K/D    超时回合   异常  策略`);
order.forEach((i, r) => print(`  ${String(r + 1).padStart(2)}   ${padl(pct(avg[i]), 7)}    ${pad(`${W[i]}-${D[i]}-${L[i]}`, 14)} ${padl(`${K[i]}/${DE[i]}`, 9)}  ${padl(kd(K[i], DE[i]), 5)}   ${padl(String(TO[i]), 6)}      ${padl(String(EX[i]), 3)}    ${strategies[i].label}${r < top ? '  → 混战' : ''}`));
print(`  （${sec()}）`);

// ── 阶段 2：前 K 名混战 ───────────────────────────────────────────────
const k = Math.min(top, n);
const picked = order.slice(0, k);
print(`\n=== 阶段 2：${k} 方混战  ${strategies.filter((_, i) => picked.includes(i)).map((s) => s.label).join(' / ')}  ${games} 局 × 3 回合，轮换出生位 ===`);
const MCHUNK = 10;
const mtasks = [];
for (let from = 0; from < games; from += MCHUNK) mtasks.push({ from, count: Math.min(MCHUNK, games - from) });
const mresults = await pool(mtasks.map((t) => ({ args: meleeArgs(picked.map((i) => strategies[i].file), t.from, t.count, `${seed}-melee`) })));
const agg = picked.map(() => ({ wins: 0, draws: 0, losses: 0, top2: 0, rankSum: 0, survived: 0, kills: 0, deaths: 0, shots: 0, hits: 0, timeouts: 0, rounds: 0, exceptions: 0 }));
for (const r of mresults) {
  if (!r || r.error) continue;
  r.teams.forEach((t, s) => { const a = agg[s]; for (const key of Object.keys(a)) a[key] += t[key] || 0; });
}
const mlab = Math.max(12, ...picked.map((i) => dw(strategies[i].label)));
print(`  名次  ${pad('策略', mlab)}  夺冠       前二       平均名次  存活率   击杀  阵亡  K/D    命中率   超时回合  异常`);
const morder = picked.map((_, s) => s).sort((a, b) => (agg[b].wins - agg[a].wins) || (agg[a].rankSum / agg[a].rounds - agg[b].rankSum / agg[b].rounds));
morder.forEach((s, r) => {
  const a = agg[s], rd = a.rounds || 1;
  print(`  ${String(r + 1).padStart(3)}   ${pad(strategies[picked[s]].label, mlab)}  ${padl(`${a.wins}/${rd}`, 9)}   ${padl(pct(a.top2 / rd), 7)}    ${padl((a.rankSum / rd).toFixed(2), 6)}    ${padl(pct(a.survived / rd), 5)}   ${padl(String(a.kills), 4)}   ${padl(String(a.deaths), 4)}  ${padl(kd(a.kills, a.deaths), 5)}  ${padl(a.shots ? pct(a.hits / a.shots) : '—', 5)}     ${padl(String(a.timeouts), 4)}      ${padl(String(a.exceptions), 3)}`);
});
print(`  （平局 ${agg.reduce((x, a) => x + a.draws, 0)} 回合；${sec()}）`);
print(`\n噪声参考：100 局胜率涨落约 ±5 个百分点；相邻名次差小于它算并列。`);

if (json) {
  console.log(JSON.stringify({
    games, seed, top: k, elapsedSec: Math.round((Date.now() - t0) / 1000), failed: failed.map((f) => f.split('：')[0]),
    strategies: strategies.map((s) => ({ id: s.spec.id, name: s.spec.name, label: s.label, file: s.file })),
    duel: { winRate: win, wdl: strategies.map((_, i) => strategies.map((__, j) => (i === j ? null : wdl(i, j)))), rows: order.map((i) => ({ index: i, avgWinRate: Math.round(avg[i] * 1000) / 1000, wins: W[i], draws: D[i], losses: L[i], kills: K[i], deaths: DE[i], timeouts: TO[i], exceptions: EX[i] })) },
    melee: { picked: picked.map((i) => strategies[i].label), rows: morder.map((s) => ({ index: picked[s], ...agg[s], avgRank: Math.round((agg[s].rankSum / (agg[s].rounds || 1)) * 100) / 100 })) },
  }));
  process.exit(failed.length || [...EX, ...agg.map((a) => a.exceptions)].some((x) => x) ? 1 : 0);
}
process.exit(failed.length ? 1 : 0);

// ── 混战一个分片：第 [from, from+count) 局；每局把阵容整体轮转 g % K 位，使每个策略在各出生位局数相同 ─
async function meleeChunk(specs, from, count, seed) {
  const K = specs.length, teams = K;
  const aggs = Array.from({ length: K }, () => ({ wins: 0, draws: 0, losses: 0, top2: 0, rankSum: 0, survived: 0, kills: 0, deaths: 0, shots: 0, hits: 0, timeouts: 0, rounds: 0, exceptions: 0 }));
  for (let g = from; g < from + count; g++) {
    const rot = g % K;
    const order = specs.map((_, i) => specs[(i + rot) % K]);          // 槽位 t 上的策略 = (t − rot) mod K
    const slotOf = (s) => (s - rot + K) % K;
    const { registry, ids } = lineupRegistry(order);
    const match = new Match(() => ({ teams, strategyIds: ids, rounds: 3, seed: `${seed}-${g}` }), registry);
    let killOrder = [];
    match.onEvent = (ev) => {
      if (ev.type === 'kill') killOrder.push(ev.victimTeam);
      if (ev.type === 'error') aggs[slotOf(ev.team)].exceptions++;
      if (ev.type !== 'roundEnd') return;
      const tanks = match.world.tanks;
      const survivors = tanks.filter((t) => t.alive).length;
      const maxHp = Math.max(0, ...tanks.filter((t) => t.alive).map((t) => t.hp));
      tanks.forEach((t) => {
        const a = aggs[slotOf(t.team)];
        a.rounds++;
        let rank;
        if (ev.reason === 'elimination') {
          if (ev.winner === t.team) rank = 1;
          else { const idx = killOrder.indexOf(t.team); const base = survivors > 0 ? 2 : 1; rank = idx >= 0 ? base + (killOrder.length - 1 - idx) : base; }
        } else if (t.alive) rank = 1 + tanks.filter((o) => o.alive && o.hp > t.hp).length;
        else { const idx = killOrder.indexOf(t.team); rank = survivors + 1 + (idx >= 0 ? killOrder.length - 1 - idx : 0); }
        a.rankSum += rank;
        if (rank <= 2) a.top2++;
        if (t.alive) a.survived++;
        if (ev.winner === t.team) a.wins++;
        else if (ev.winner === null && (ev.reason === 'elimination' || (t.alive && t.hp === maxHp))) a.draws++;
        else a.losses++;
        if (ev.reason === 'timeout') a.timeouts++;
        a.kills += t.kills; a.deaths += t.deaths; a.shots += t.shots; a.hits += t.hits;
      });
      killOrder = [];
    };
    match.start();
    let steps = 0;
    const maxSteps = Math.round((CONFIG.round.timeLimit + CONFIG.round.countdown + 3.2 + 4) * 3 * 60) + 600;
    while (match.phase !== 'matchOver' && steps++ < maxSteps) match.step(STEP);
  }
  return { teams: aggs };
}
