// 策略评估共享库：静态检查、对局统计、分数与等级。check.mjs / rank.mjs 共用。
import { readFileSync, existsSync } from 'node:fs';

import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadStrategySpec } from '../../tools/lib/strategies.mjs';
import { Match } from '../../src/engine/match.js';
import { CONFIG } from '../../src/engine/config.js';

export const KIT_DIR = dirname(dirname(fileURLToPath(import.meta.url)));   // strategy-kit/lib → strategy-kit
const now = () => performance.now();
const r3 = (v) => Math.round(v * 1000) / 1000;

/**
 * 战报里的"错误"= 抛异常（有堆栈）+ cmd/api 含非有限数等警告（无堆栈）。两者都算必须修复。
 * @param {number} warns 警告的战报条数（每车每 3 秒最多 1 条，所以是下限）
 * @param {number} thrown decide() 真实抛异常的次数（引擎逐次计数）
 */
export function errSummary(warns, thrown) {
  return thrown && warns ? `策略错误：抛异常 ${thrown} 次，另有 ${warns} 条 cmd/api 参数警告`
    : thrown ? `decide() 抛出异常 ${thrown} 次`
    : `decide() 没有抛异常，但战报有 ${warns} 条警告（cmd 或 api 参数含非有限数 / rng 区间写反等）`;
}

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
// 4 方混战（--teams 4）：候选 + 三个官方策略同场，候选轮换出生位。
// score = 100 × (teams − 平均名次) / (teams − 1)：名次 1 → 100，随机（平均 2.5）→ 50，垫底 → 0。
// 阈值由官方策略互打的基线定（api.angleTo / 残局 / 打转 / 出生点对称修复之后）：example ≈ 40、demo-attack ≈ 54~59、demo-defense ≈ 49~54（见 STRATEGY_STANDARD.md「混战标准」）
export const MELEE_LINEUP = ['example', 'demo-attack', 'demo-defense'];
export const T_MELEE = { l1: 45, l2: 55, l3: 65, timeoutRate: 0.5 };

/**
 * 把参数解析成文件路径。
 * 裸 id（如 example、kit-verify）只解析**公开**策略：strategies/ 里已安装的、strategy-kit/samples/ 里的参考策略；
 * strategy-kit/ 里的工作文件是各 AI 未完成的工作，不按 id 解析（别人 list 不到、--vs 也找不到——公平）。
 * 引用自己的文件请带 .js 或路径（相对当前目录或 strategy-kit/）。
 */
export function resolveStrategyPath(arg) {
  if (/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(arg)) {
    const p = [resolve(ROOT, 'strategies', arg), resolve(ROOT, 'strategies', `${arg}.js`), resolve(KIT_DIR, 'samples', arg), resolve(KIT_DIR, 'samples', `${arg}.js`)]
      .find((x) => existsSync(x));
    if (p) return p;
  }
  const p = [resolve(arg), resolve(KIT_DIR, arg)].find((x) => existsSync(x));
  return p || resolve(arg);
}

/**
 * 按队伍槽位登记策略，返回 { registry, ids } 交给 Match。
 * 注册表以 id 为键，所以两份 id 相同的文件（自博弈 a.js vs a.js；或复制出来忘改 id 的两个版本）
 * 直接 new Map([[id, a], [id, b]]) 会互相覆盖——队伍 0 会静默跑对手的代码。这里给第 2 份起加 #2、#3 后缀，
 * 引擎事件里的 strategy 名仍然是策略自己声明的 id，不受影响。
 * @param {object[]} specs 每个队伍槽位要用的策略对象（顺序 = 队伍号）
 */
export function lineupRegistry(specs) {
  const registry = new Map(), ids = [], seen = new Map();
  for (const s of specs) {
    const n = seen.get(s.id) || 0;
    seen.set(s.id, n + 1);
    const key = n ? `${s.id}#${n + 1}` : s.id;
    registry.set(key, s);
    ids.push(key);
  }
  return { registry, ids };
}

/** 解析一个对手引用（id / 文件名 / 路径，strategies/ 或 strategy-kit/ 里都行）并加载 */
export async function loadOpponent(ref) {
  return loadStrategySpec(resolveStrategyPath(String(ref)), { quiet: true });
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
  const opp = await loadOpponent(oppId);
  const { registry, ids } = lineupRegistry([cand, opp]);              // 按槽位登记：同 id 的两份文件互不覆盖
  const s = { opp: oppId, games, wins: 0, draws: 0, losses: 0, exceptions: 0, exceptionCount: 0, warnEvents: 0, thrownEvents: 0, timeouts: 0, rounds: 0, kills: 0, deaths: 0, shots: 0, hits: 0, hpLeft: 0, errorSamples: [], perGame: [] };
  for (let i = 0; i < games; i++) {
    const match = new Match(() => ({ teams: 2, strategyIds: ids, rounds, seed: `${seed}-${oppId}-${i}` }), registry);
    match.onEvent = (ev) => {
      if (ev.type === 'error') {
        s.exceptions++;                                               // 战报条数（引擎每 3 秒最多记 1 条）
        if (ev.stack) s.thrownEvents++; else s.warnEvents++;          // 有堆栈 = 抛异常；无堆栈 = cmd/api 参数警告
        if (ev.team === 0 && s.errorSamples.length < 3) {
          const where = firstUserFrame(ev.stack);
          const sample = where ? `${ev.message}  @ ${where}` : ev.message;
          if (!s.errorSamples.includes(sample)) s.errorSamples.push(sample);   // 同一条只留一份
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
    const maxSteps = Math.round((CONFIG.round.timeLimit + CONFIG.round.countdown + 3.2 + 4) * rounds * 60) + 600;
    while (match.phase !== 'matchOver' && steps++ < maxSteps) match.step(STEP);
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

/**
 * 多方混战：候选 + (teams-1) 个对手同场（默认官方三策略；--vs 可换成任意策略），候选按场次轮换出生位（消除位置偏差）。
 * 每回合给候选排名次：全歼 → 冠军第 1，其余按被淘汰的先后倒序；超时 → 幸存者按剩余血量排（并列同名次），被淘汰者排在其后。
 * 夺冠 = 官方 winner 是候选；平局 = 全歼式同归于尽（引擎未判胜者），或超时且候选与最高血量并列；前二 = 名次 ≤ 2。
 */
export async function runMelee(cand0, { teams = 4, opponents = MELEE_LINEUP, games = 20, rounds = 3, seed = 'standard', verbose = false } = {}) {
  if (teams < 3) throw new Error('混战至少 3 方');
  if (opponents.length !== teams - 1) throw new Error(`混战需要 teams-1 = ${teams - 1} 个对手，收到 ${opponents.length}`);
  const cand = timed(cand0);
  const oppSpecs = [];
  for (const o of opponents) oppSpecs.push(await loadOpponent(o));
  const s = { teams, lineup: [cand.id, ...opponents], games, rounds: 0, wins: 0, draws: 0, losses: 0, top2: 0, rankSum: 0, survived: 0, exceptions: 0, exceptionCount: 0, warnEvents: 0, thrownEvents: 0, timeouts: 0, kills: 0, deaths: 0, shots: 0, hits: 0, wallHits: 0, hpLeft: 0, errorSamples: [], perGame: [] };
  for (let i = 0; i < games; i++) {
    const slot = i % teams;                                   // 轮换出生位
    const specs = [...oppSpecs]; specs.splice(slot, 0, cand);   // 候选只占自己的槽位：即使它与某个对手是同一 id，计时的也只有它
    const { registry, ids } = lineupRegistry(specs);
    const match = new Match(() => ({ teams, strategyIds: ids, rounds, seed: `${seed}-melee-${i}` }), registry);
    let killOrder = [], gameRanks = [];
    match.onEvent = (ev) => {
      if (ev.type === 'kill') killOrder.push(ev.victimTeam);
      if (ev.type === 'error') {
        s.exceptions++;
        if (ev.stack) s.thrownEvents++; else s.warnEvents++;
        if (ev.team === slot && s.errorSamples.length < 3) { const where = firstUserFrame(ev.stack); const sample = where ? `${ev.message}  @ ${where}` : ev.message; if (!s.errorSamples.includes(sample)) s.errorSamples.push(sample); }
      }
      if (ev.type === 'roundEnd') {
        s.rounds++;
        if (ev.reason === 'timeout') s.timeouts++;
        const tanks = match.world.tanks;
        const me = tanks.find((t) => t.team === slot);
        // 名次
        let rank;
        if (ev.reason === 'elimination') {
          if (ev.winner === slot) rank = 1;
          else {
            // 有幸存者：幸存者第 1，阵亡者按被淘汰先后倒序从第 2 起；全员同一步阵亡（同归于尽平局）：最后倒下的就是第 1
            const idx = killOrder.indexOf(slot);
            const base = killOrder.length < teams ? 2 : 1;
            rank = idx >= 0 ? base + (killOrder.length - 1 - idx) : base;
          }
        } else {
          const alive = tanks.filter((t) => t.alive);
          if (me.alive) rank = 1 + alive.filter((t) => t.team !== slot && t.hp > me.hp).length;
          else { const idx = killOrder.indexOf(slot); rank = alive.length + 1 + (idx >= 0 ? killOrder.length - 1 - idx : 0); }
        }
        s.rankSum += rank; gameRanks.push(rank);
        if (rank <= 2) s.top2++;
        if (me.alive) s.survived++;
        // 平局：全歼式同归于尽（引擎未判胜者，没人赢也不该人人算输），或超时候选与最高血量并列
        if (ev.winner === slot) s.wins++;
        else if (ev.winner === null && (ev.reason === 'elimination' || (me.alive && me.hp === Math.max(...tanks.filter((t) => t.alive).map((t) => t.hp))))) s.draws++;
        else s.losses++;
        s.kills += me.kills; s.deaths += me.deaths; s.shots += me.shots; s.hits += me.hits; s.wallHits += me.wallHits || 0; s.hpLeft += me.hp;
        s.exceptionCount += Math.min(me.errors, 1e6);
        killOrder = [];
      }
    };
    match.start();
    let steps = 0;
    const maxSteps = Math.round((CONFIG.round.timeLimit + CONFIG.round.countdown + 3.2 + 4) * rounds * 60) + 600;
    while (match.phase !== 'matchOver' && steps++ < maxSteps) match.step(STEP);
    if (verbose) s.perGame.push({ i, seed: `${seed}-melee-${i}`, slot, ranks: gameRanks, score: match.scores[slot], standings: match.standings.map((x) => `${x.team}:${x.score}`).join(' ') });
    gameRanks = [];
  }
  const n = s.rounds || 1;
  s.winRate = (s.wins + 0.5 * s.draws) / n;
  s.top2Rate = s.top2 / n;
  s.survivalRate = s.survived / n;
  s.avgRank = r3(s.rankSum / n);
  s.timeoutRate = s.timeouts / n;
  s.accuracy = s.shots ? s.hits / s.shots : 0;
  s.score = Math.round((100 * (teams - s.avgRank) / (teams - 1)) * 10) / 10;
  s.decideMs = timingSummary(cand.stat);
  return s;
}

/**
 * 完整评估：L0 + 三个官方对手（1v1，默认）或 N 方混战（teams ≥ 3），给出标准分与等级。
 * vs = [对手…] 时为**自定义对手模式**：对手可以是任何策略（id / 文件 / strategy-kit 里的文件），
 * 1v1 分数 = 对各对手胜率的等权平均（平局记半胜），混战分数仍是名次制；但两者都**不评级、不与标准分可比**
 * （阈值是按官方三策略标定的）。返回 { compliant, problems, id, name, vs, results, score, level, ... }
 */
export async function evaluate(cand, { games = 20, seed = 'standard', verbose = false, teams = 2, vs = null } = {}) {
  const custom = Array.isArray(vs) && vs.length > 0;
  const out = { id: cand.id, name: cand.name, file: cand.source, params: cand.params ?? {}, games, seed, teams, vs: custom ? [...new Set(vs)] : null, compliant: false, problems: [], results: {}, score: 0, level: 0, levelName: LEVEL_NAMES[0], exceptions: 0, exceptionCount: 0, warnEvents: 0, errorSamples: [], decideMs: { calls: 0, avgMs: 0, maxMs: 0 }, needs: {} };
  const problems = staticCheck(readFileSync(cand.source, 'utf8'));
  if (problems.length) { out.problems = problems; return out; }
  if (teams >= 3) return evaluateMelee(cand, out, { teams, games, seed, verbose, opponents: out.vs ?? MELEE_LINEUP });
  const oppRefs = out.vs ?? OPPONENTS;
  // 试运行 1 回合
  const dry = await runMatchup(cand, oppRefs[0], { games: 1, rounds: 1, seed: `${seed}-dry` });
  if (dry.exceptions) { out.problems = [errSummary(dry.warnEvents, dry.exceptionCount)]; out.exceptions += dry.exceptions; out.exceptionCount += dry.exceptionCount; out.warnEvents += dry.warnEvents; out.errorSamples = dry.errorSamples; out.decideMs = dry.decideMs; return out; }
  out.compliant = true;
  let calls = 0, total = 0;
  for (const oppRef of oppRefs) {
    out.results[oppRef] = await runMatchup(cand, oppRef, { games, seed, verbose });
    out.exceptions += out.results[oppRef].exceptions;
    out.exceptionCount += out.results[oppRef].exceptionCount;
    out.warnEvents += out.results[oppRef].warnEvents;
    out.errorSamples.push(...out.results[oppRef].errorSamples);
    const d = out.results[oppRef].decideMs;
    out.decideMs.maxMs = Math.max(out.decideMs.maxMs, d.maxMs); calls += d.calls; total += d.avgMs * d.calls;
  }
  out.errorSamples = out.errorSamples.slice(0, 3);
  out.decideMs.calls = calls; out.decideMs.avgMs = calls ? r3(total / calls) : 0;
  if (out.exceptions) {
    out.problems = [`${errSummary(out.warnEvents, out.exceptionCount)}——先修再谈分数${out.errorSamples.length ? '：' + out.errorSamples.join('；') : ''}`];
    out.score = 0; out.level = 0; out.levelName = '策略异常'; return out;
  }
  if (custom) {
    const list = Object.values(out.results);
    const totalRounds = list.reduce((a, o) => a + o.rounds, 0), totalTimeouts = list.reduce((a, o) => a + o.timeouts, 0);
    out.timeoutRate = totalRounds ? totalTimeouts / totalRounds : 0;
    out.score = Math.round(100 * (list.reduce((a, o) => a + o.winRate, 0) / list.length) * 10) / 10;
    out.level = null; out.levelName = '自定义对手（不评级）';
    return out;
  }
  const need = (f) => Math.ceil(games * f);
  out.needs = { l1ex: need(T.l1ex), l2ex: need(T.l2ex), l2demo: need(T.l2demo), l3: need(T.l3) };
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

/** 混战评估：试运行 1 回合 → 正式 N 场；等级按 T_MELEE（自定义对手时不评级） */
async function evaluateMelee(cand, out, { teams, games, seed, verbose, opponents = MELEE_LINEUP }) {
  const dry = await runMelee(cand, { teams, opponents, games: 1, rounds: 1, seed: `${seed}-dry` });
  if (dry.exceptions) { out.problems = [errSummary(dry.warnEvents, dry.exceptionCount)]; out.exceptions = dry.exceptions; out.exceptionCount = dry.exceptionCount; out.warnEvents = dry.warnEvents; out.errorSamples = dry.errorSamples; out.decideMs = dry.decideMs; return out; }
  out.compliant = true;
  const m = await runMelee(cand, { teams, opponents, games, seed, verbose });
  out.melee = m; out.results = { melee: m };
  out.exceptions = m.exceptions; out.exceptionCount = m.exceptionCount; out.warnEvents = m.warnEvents; out.errorSamples = m.errorSamples.slice(0, 3); out.decideMs = m.decideMs; out.timeoutRate = m.timeoutRate;
  if (out.exceptions) { out.problems = [`${errSummary(out.warnEvents, out.exceptionCount)}——先修再谈分数${out.errorSamples.length ? '：' + out.errorSamples.join('；') : ''}`]; out.score = 0; out.level = 0; out.levelName = '策略异常'; return out; }
  out.score = m.score;
  if (out.vs) { out.level = null; out.levelName = '自定义对手（不评级）'; out.needs = {}; return out; }
  out.needs = { l1: T_MELEE.l1, l2: T_MELEE.l2, l3: T_MELEE.l3, timeoutRate: T_MELEE.timeoutRate };
  const l1 = out.score >= T_MELEE.l1 && out.timeoutRate <= T_MELEE.timeoutRate;
  const l2 = l1 && out.score >= T_MELEE.l2;
  const l3 = l2 && out.score >= T_MELEE.l3;
  out.level = l3 ? 3 : l2 ? 2 : l1 ? 1 : 0;
  out.levelName = out.level ? LEVEL_NAMES[out.level] : '合规但未达「可用」';
  return out;
}

/** 单个对手的快速基准（训练迭代用） */
export async function bench(cand, oppId, { games = 10, seed = 'dev' } = {}) {
  return runMatchup(cand, oppId, { games, seed });
}

export { r3 };

/**
 * 两个策略直接对打：逐场轮换红蓝方（第 1 场 a 为红队），同种子可复现。同一个文件可以和自己打（每辆坦克各自 create，互不共享状态）。
 * 返回 { games, rounds, winsA, draws, winsB, winRateA（平局记半胜）, timeouts, killsA, killsB, exceptionsA, exceptionsB }
 */
export async function duel(a, b, { games = 20, seed = 'duel', rounds = 3 } = {}) {
  const s = { games, rounds, winsA: 0, draws: 0, winsB: 0, timeouts: 0, killsA: 0, killsB: 0, exceptionsA: 0, exceptionsB: 0 };
  for (let i = 0; i < games; i++) {
    const teamA = i % 2;                                       // 轮换红蓝方，抵消出生位偏差
    const { registry, ids } = lineupRegistry(teamA ? [b, a] : [a, b]);
    const match = new Match(() => ({ teams: 2, strategyIds: ids, rounds, seed: `${seed}-${i}` }), registry);
    match.onEvent = (ev) => {
      if (ev.type === 'error') { if (ev.team === teamA) s.exceptionsA++; else s.exceptionsB++; }
      if (ev.type === 'roundEnd' && ev.reason === 'timeout') s.timeouts++;
    };
    match.start();
    let steps = 0;
    const maxSteps = Math.round((CONFIG.round.timeLimit + CONFIG.round.countdown + 3.2 + 4) * rounds * 60) + 600;
    while (match.phase !== 'matchOver' && steps++ < maxSteps) match.step(STEP);
    const sa = match.scores[teamA], sb = match.scores[1 - teamA];
    if (sa > sb) s.winsA++; else if (sa < sb) s.winsB++; else s.draws++;
    s.killsA += match.kills[teamA]; s.killsB += match.kills[1 - teamA];
  }
  s.winRateA = (s.winsA + 0.5 * s.draws) / games;
  return s;
}

export { loadStrategySpec };
