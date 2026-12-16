// 策略评估共享库：静态检查、对局统计、分数与等级。check.mjs / rank.mjs 共用。
import { readFileSync, existsSync } from 'node:fs';

import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadStrategySpec } from '../../tools/lib/strategies.mjs';
import { Match } from '../../src/engine/match.js';

export const KIT_DIR = dirname(dirname(fileURLToPath(import.meta.url)));   // strategy-kit/lib → strategy-kit
const now = () => performance.now();
const r3 = (v) => Math.round(v * 1000) / 1000;

/** 从错误堆栈里找出第一帧不在引擎里的调用（通常就是策略文件里的那一行） */
export function firstUserFrame(stack) {
  if (!stack) return null;
  for (const line of String(stack).split('\n')) {
    if (!/^\s+at\s/.test(line) || /src\/engine\//.test(line) || /node:internal/.test(line)) continue;
    return line.trim().replace(/^at\s+/, '').replace(/^async\s+/, '');
  }
  return null;
}

/**
 * 给策略包一层 decide() 计时（只统计候选策略，不改行为）。
 * 返回 { ...spec, stat: { calls, totalMs, maxMs } }；spec.create 返回的对象会被包一层 decide。
 */
export function timed(spec) {
  const stat = { calls: 0, totalMs: 0, maxMs: 0 };
  return {
    ...spec, stat,
    create(api, params) {                       // 透传 params：World 调用 create(api, strat.params)
      const brain = spec.create(api, params);
      if (!brain || typeof brain.decide !== 'function') return brain;
      return { decide(obs) { const t0 = now(); const r = brain.decide(obs); const ms = now() - t0; stat.calls++; stat.totalMs += ms; if (ms > stat.maxMs) stat.maxMs = ms; return r; } };
    },
  };
}
export const timingSummary = (stat) => ({ calls: stat.calls, avgMs: stat.calls ? r3(stat.totalMs / stat.calls) : 0, maxMs: r3(stat.maxMs) });
export const ROOT = resolve(KIT_DIR, '..');
export const STEP = 1 / 60;
export const OPPONENTS = ['example', 'demo-attack', 'demo-defense'];
export const OPPONENT_WEIGHTS = { example: 0.4, 'demo-attack': 0.3, 'demo-defense': 0.3 };
export const LEVEL_NAMES = ['不合规', '可用', '良好', '优秀'];
export const LEVELS = { usable: 1, good: 2, excellent: 3 };
// 阈值（胜率比例，平局记半胜）：可用=不明显弱于基线；良好=明显强于基线；优秀=全面压过官方三者
export const T = { l1ex: 0.35, l2ex: 0.55, l2demo: 0.45, l3: 0.6 };

/** 把参数解析成文件路径：相对当前目录 / strategy-kit/ / strategies/ 里的 id */
export function resolveStrategyPath(arg) {
  if (/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(arg)) {
    const p = [resolve(arg), resolve(KIT_DIR, arg), resolve(KIT_DIR, `${arg}.js`), resolve(ROOT, 'strategies', arg), resolve(ROOT, 'strategies', `${arg}.js`)]
      .find((x) => existsSync(x));
    if (p) return p;
  }
  const p = [resolve(arg), resolve(KIT_DIR, arg)].find((x) => existsSync(x));
  return p || resolve(arg);
}

/** L0 静态检查：零 import、无禁用项 */
export function staticCheck(code) {
  const problems = [];
  if (/^\s*import\s/m.test(code) || /\bimport\s*\(/.test(code)) problems.push('包含 import（策略必须零 import）');
  const banned = [
    [/\bMath\.random\b/, 'Math.random（请用 api.rng）'],
    [/\bsetTimeout\b|\bsetInterval\b/, 'setTimeout/setInterval（decide 必须同步返回）'],
    [/\basync\b|\bawait\b|\bPromise\b/, 'async/await/Promise（decide 必须同步返回）'],
    [/\bfetch\s*\(/, 'fetch'], [/\blocalStorage\b/, 'localStorage'], [/\bdocument\./, 'document'],
    [/\bwindow\./, 'window'], [/\bconsole\./, 'console（请用 api.log）'], [/\brequire\s*\(/, 'require'],
  ];
  for (const [re, msg] of banned) if (re.test(code)) problems.push(`使用了禁用项：${msg}`);
  return problems;
}

/** 跑一组对局（被测策略为红队），返回统计 */
export async function runMatchup(cand0, oppId, { games = 20, rounds = 3, seed = 'standard', quiet = true, verbose = false } = {}) {
  const cand = timed(cand0);                                          // 候选策略计时（decide 毫秒）
  const opp = await loadStrategySpec(oppId, { quiet });
  const registry = new Map([[cand.id, cand], [opp.id, opp]]);
  const ids = [cand.id, opp.id];
  const s = { opp: oppId, games, wins: 0, draws: 0, losses: 0, exceptions: 0, exceptionCount: 0, timeouts: 0, rounds: 0, kills: 0, deaths: 0, shots: 0, hits: 0, hpLeft: 0, errorSamples: [], perGame: [] };
  for (let i = 0; i < games; i++) {
    const match = new Match(() => ({ teams: 2, strategyIds: ids, rounds, seed: `${seed}-${oppId}-${i}` }), registry);
    match.onEvent = (ev) => {
      if (ev.type === 'error') {
        s.exceptions++;                                               // 战报条数（引擎每 3 秒最多记 1 条）
        if (ev.team === 0 && s.errorSamples.length < 3) {
          const where = firstUserFrame(ev.stack);
          s.errorSamples.push(where ? `${ev.message}  @ ${where}` : ev.message);
        }
      }
      if (ev.type === 'roundEnd') {
        s.rounds++;
        if (ev.reason === 'timeout') s.timeouts++;
        const t = match.world.tanks[0];
        s.kills += t.kills; s.deaths += t.deaths; s.shots += t.shots; s.hits += t.hits; s.hpLeft += t.hp;
        s.exceptionCount += Math.min(t.errors, 1e6);                  // 真实异常次数（引擎计数）
      }
    };
    match.start();
    let steps = 0;
    while (match.phase !== 'matchOver' && steps++ < 40000) match.step(STEP);
    const mine = match.scores[0], theirs = Math.max(...match.scores.slice(1));
    if (mine > theirs) s.wins++; else if (mine === theirs) s.draws++; else s.losses++;
    if (verbose) s.perGame.push({ i, seed: `${seed}-${oppId}-${i}`, score: `${mine}:${theirs}`, timeouts: match.history.filter((h) => h.reason === 'timeout').length });
  }
  s.winRate = (s.wins + 0.5 * s.draws) / games;                       // 平局记半胜
  s.decidedWinRate = games > s.draws ? s.wins / (games - s.draws) : 0;
  s.timeoutRate = s.rounds ? s.timeouts / s.rounds : 0;
  s.accuracy = s.shots ? s.hits / s.shots : 0;
  s.decideMs = timingSummary(cand.stat);
  return s;
}

/** 完整评估：L0 + 三个对手。返回 { compliant, problems, id, name, results, score, level, ... } */
export async function evaluate(cand, { games = 20, seed = 'standard', verbose = false } = {}) {
  const out = { id: cand.id, name: cand.name, file: cand.source, params: cand.params ?? {}, games, seed, compliant: false, problems: [], results: {}, score: 0, level: 0, levelName: LEVEL_NAMES[0], exceptions: 0, exceptionCount: 0, errorSamples: [], decideMs: { calls: 0, avgMs: 0, maxMs: 0 }, needs: {} };
  const problems = staticCheck(readFileSync(cand.source, 'utf8'));
  if (problems.length) { out.problems = problems; return out; }
  // 试运行 1 回合
  const dry = await runMatchup(cand, 'example', { games: 1, rounds: 1, seed: `${seed}-dry` });
  if (dry.exceptions) { out.problems = [`试运行中 decide() 抛出异常（${dry.exceptionCount} 次）——见下方样例`]; out.exceptions += dry.exceptions; out.exceptionCount += dry.exceptionCount; out.errorSamples = dry.errorSamples; out.decideMs = dry.decideMs; return out; }
  out.compliant = true;
  let calls = 0, total = 0;
  for (const oppId of OPPONENTS) {
    out.results[oppId] = await runMatchup(cand, oppId, { games, seed, verbose });
    out.exceptions += out.results[oppId].exceptions;
    out.exceptionCount += out.results[oppId].exceptionCount;
    out.errorSamples.push(...out.results[oppId].errorSamples);
    const d = out.results[oppId].decideMs;
    out.decideMs.maxMs = Math.max(out.decideMs.maxMs, d.maxMs); calls += d.calls; total += d.avgMs * d.calls;
  }
  out.errorSamples = out.errorSamples.slice(0, 3);
  out.decideMs.calls = calls; out.decideMs.avgMs = calls ? r3(total / calls) : 0;
  const need = (f) => Math.ceil(games * f);
  out.needs = { l1ex: need(T.l1ex), l2ex: need(T.l2ex), l2demo: need(T.l2demo), l3: need(T.l3) };
  if (out.exceptions) {
    out.problems = [`decide() 抛出异常：共 ${out.exceptionCount} 次（战报记录 ${out.exceptions} 条）——先修异常再谈分数${out.errorSamples.length ? '：' + out.errorSamples.join('；') : ''}`];
    out.score = 0; out.level = 0; out.levelName = '策略异常'; return out;
  }
  out.score = Math.round(100 * OPPONENTS.reduce((acc, o) => acc + OPPONENT_WEIGHTS[o] * out.results[o].winRate, 0) * 10) / 10;
  const r = out.results, ex = r.example, at = r['demo-attack'], df = r['demo-defense'];
  const totalRounds = ex.rounds + at.rounds + df.rounds, totalTimeouts = ex.timeouts + at.timeouts + df.timeouts;
  out.timeoutRate = totalRounds ? totalTimeouts / totalRounds : 0;
  const l1 = ex.wins >= need(T.l1ex) && out.timeoutRate <= 0.3;
  const l2 = l1 && ex.wins >= need(T.l2ex) && at.wins >= need(T.l2demo) && df.wins >= need(T.l2demo);
  const l3 = l2 && ex.wins >= need(T.l3) && at.wins >= need(T.l3) && df.wins >= need(T.l3);
  out.level = l3 ? 3 : l2 ? 2 : l1 ? 1 : 0;
  out.levelName = out.level ? LEVEL_NAMES[out.level] : '合规但未达「可用」';
  return out;
}

/** 单个对手的快速基准（训练迭代用） */
export async function bench(cand, oppId, { games = 10, seed = 'dev' } = {}) {
  return runMatchup(cand, oppId, { games, seed });
}

export { r3 };

/** 两个策略直接对打（a 为红队） */
export async function duel(a, b, { games = 20, seed = 'duel' } = {}) {
  const registry = new Map([[a.id, a], [b.id, b]]);
  const ids = [a.id, b.id];
  const s = { games, winsA: 0, draws: 0, winsB: 0, exceptionsA: 0, exceptionsB: 0 };
  for (let i = 0; i < games; i++) {
    const match = new Match(() => ({ teams: 2, strategyIds: ids, rounds: 3, seed: `${seed}-${i}` }), registry);
    match.onEvent = (ev) => { if (ev.type === 'error') { if (ev.team === 0) s.exceptionsA++; else s.exceptionsB++; } };
    match.start();
    let steps = 0;
    while (match.phase !== 'matchOver' && steps++ < 40000) match.step(STEP);
    const sa = match.scores[0], sb = match.scores[1];
    if (sa > sb) s.winsA++; else if (sa < sb) s.winsB++; else s.draws++;
  }
  s.winRateA = (s.winsA + 0.5 * s.draws) / games;
  return s;
}

export { loadStrategySpec };
