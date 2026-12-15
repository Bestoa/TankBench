#!/usr/bin/env node
// 运行时记录器：headless 跑对局，把逐帧真值 + 策略输入(obs) + 策略输出(cmd) + 全部事件写成 NDJSON（每行一个 JSON 对象）。
// check.mjs 只给结果，这里给过程——用于精细分析、复现问题、生成训练数据。
//
// 用法：node tools/record.mjs <策略文件或id> [选项]
//   --vs <x>        对手：路径 / strategies/ 下的 id（默认 example）；--teams > 2 时其余队伍都用它
//   --teams N       阵营数 2~8（默认 2，候选为红队）
//   --rounds N      每场回合数（默认 1）
//   --games N       场数；第 g 场的种子为 `<seed>-<g>`（默认 1）
//   --seed S        种子基串（默认 record）——同种子 + 同策略可完整复现
//   --hz N          采样频率 1~60（默认 20；每 round(60/N) 个模拟步记一帧，60 = 每步都记）。事件不受采样影响，全部记录
//   --obs <mode>    策略看到的内容：full 完整 enemies + bullets（默认）| summary 只记数量 | none 不记
//   --out <path>    输出文件；省略或给目录时自动命名 .records/<候选>-vs-<对手>-t<阵营>-<seed>-<时间>.ndjson；`-` 输出到 stdout
// 退出码：0 成功；1 策略有异常；2 无法加载
//
// 行类型（每行都有 type 字段）：
//   meta    整个文件一条：设置、引擎参数快照（config）、策略列表
//   round   每回合开始：地图尺寸、cells（w*h 位字符串，行主序，0 空 / 1 砖 / 2 钢）、各车出生点与策略
//   frame   每 1/hz 秒：所有坦克真值 + cmd + obs，以及场上全部炮弹
//   event   引擎事件原样放在 ev 里：fire / hit / wallHit / wallBreak / kill / error / log / battleStart / roundEnd / matchEnd …
//   game    每场结束：比分、各队累计 shots / hits / kills / deaths / wallHits / errors
//
// 墙体随时间的变化用 event 重建：wallHit(broke=true) 或 wallBreak 把对应格清空；砖的初始 HP 见 meta.config.map.brickHp。
//
// 读取示例（jq）：
//   jq -c 'select(.type=="event" and .ev.type=="fire") | .ev.team' x.ndjson | sort | uniq -c      # 每队开火次数
//   jq -c 'select(.type=="frame" and .r==1 and .t>=10 and .t<11) | .tanks[0].cmd' x.ndjson      # 第 1 回合 10~11 秒红队的决策序列
//   jq -c 'select(.type=="frame") | .tanks[] | select(.cmd.label=="躲避") | .t' x.ndjson          # 红队处于"躲避"的时刻
import { createWriteStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { Match } from '../src/engine/match.js';
import { CONFIG } from '../src/engine/config.js';
import { loadStrategySpec } from './lib/strategies.mjs';

const STEP = 1 / 60;
const argv = process.argv.slice(2);
const fileArg = argv.find((a) => !a.startsWith('--'));
const opt = (name, def) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : def; };
const USAGE = '用法: node tools/record.mjs <策略文件或id> [--vs 对手] [--teams N] [--rounds N] [--games N] [--seed S] [--hz N] [--obs full|summary|none] [--out 路径|-]';
if (!fileArg) { console.log(USAGE); process.exit(2); }

const clampInt = (v, lo, hi, def) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def; };
const teams = clampInt(opt('teams', 2), 2, 8, 2);
const rounds = clampInt(opt('rounds', 1), 1, 50, 1);
const games = clampInt(opt('games', 1), 1, 1000, 1);
const seed = String(opt('seed', 'record'));
const hz = clampInt(opt('hz', 20), 1, 60, 20);
const every = Math.max(1, Math.round(60 / hz));
const obsMode = ['full', 'summary', 'none'].includes(opt('obs', 'full')) ? opt('obs', 'full') : 'full';

let cand, opp;
try {
  cand = await loadStrategySpec(fileArg, { quiet: true });
  opp = await loadStrategySpec(opt('vs', 'example'), { quiet: true });
} catch (e) {
  console.log('加载失败：' + ((e && e.message) || e));
  process.exit(2);
}

// ---------------------------------------------------------------- 输出目标
const toStdout = opt('out', null) === '-';
const autoName = `${cand.id}-vs-${opp.id}-t${teams}-${seed}-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.ndjson`;
let outPath = opt('out', null);
if (!toStdout) {
  if (!outPath) outPath = resolve('.records', autoName);
  else if (existsSync(outPath) && statSync(outPath).isDirectory()) outPath = resolve(outPath, autoName);
  mkdirSync(dirname(outPath), { recursive: true });
}
const out = toStdout ? process.stdout : createWriteStream(outPath);
const write = (obj) => out.write(JSON.stringify(obj) + '\n');
const progress = toStdout ? console.error : console.log;

// ---------------------------------------------------------------- 序列化
const r3 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null);
const pt = (p) => (p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: r3(p.x), y: r3(p.y) } : null);

function cmdLine(c) {
  if (!c) return null;
  const d = c.debug || {};
  return { th: r3(c.throttle), tn: r3(c.turn), aim: r3(c.aim), fire: c.fire ? 1 : 0, label: d.label ?? null, moveTo: pt(d.moveTo), target: pt(d.target) };
}

/** 策略这一步看到的 obs：full = 完整敌人 + 来袭炮弹（位置含传感器噪声，正是策略拿到的值） */
function obsLine(obs) {
  if (obsMode === 'none' || !obs) return undefined;
  if (obsMode === 'summary') return { en: obs.enemies.length, bl: obs.bullets.length, snd: obs.sounds.length };
  return {
    en: obs.enemies.map((e) => ({ id: e.id, team: e.team, x: r3(e.x), y: r3(e.y), vx: r3(e.vx), vy: r3(e.vy), h: r3(e.heading), tu: r3(e.turret), hp: r3(e.hp), dist: r3(e.dist) })),
    bl: obs.bullets.map((b) => ({ x: r3(b.x), y: r3(b.y), vx: r3(b.vx), vy: r3(b.vy), team: b.team, dist: r3(b.dist) })),
    snd: obs.sounds.length,
    hit: obs.lastHit ? { byTeam: obs.lastHit.byTeam, t: r3(obs.lastHit.time) } : null,
  };
}

function frameLine(world, g, r) {
  return {
    type: 'frame', t: r3(world.battleTime), g, r, st: world.state,
    tanks: world.tanks.map((t) => ({
      id: t.id, team: t.team, x: r3(t.x), y: r3(t.y), h: r3(t.heading), tu: r3(t.turret), v: r3(t.speed),
      hp: r3(t.hp), cd: r3(t.cooldown), alive: t.alive ? 1 : 0, blk: r3(t.blocked), sh: t.shots, hi: t.hits,
      cmd: cmdLine(t.cmd), obs: obsLine(t.obs),
    })),
    bullets: world.bullets.map((b) => [r3(b.x), r3(b.y), r3(b.vx), r3(b.vy), b.team, b.owner]),
  };
}

// ---------------------------------------------------------------- 开跑
const ids = Array.from({ length: teams }, (_, i) => (i === 0 ? cand.id : opp.id));
const registry = new Map([[cand.id, cand], [opp.id, opp]]);
const emptyTeam = () => ({ shots: 0, hits: 0, kills: 0, deaths: 0, wallHits: 0, errors: 0 });
const grand = Array.from({ length: teams }, emptyTeam);
const eventCounts = {};
let frames = 0;
const t0 = Date.now();

write({
  type: 'meta', version: 1, created: new Date().toISOString(), hz, every, obs: obsMode, step: STEP, teams, rounds, games, seed,
  config: JSON.parse(JSON.stringify(CONFIG)),
  strategies: [
    { role: 'candidate', id: cand.id, name: cand.name, file: cand.source },
    { role: 'opponent', id: opp.id, name: opp.name, file: opp.source },
  ],
});

for (let g = 0; g < games; g++) {
  const gameSeed = `${seed}-${g}`;
  const match = new Match(() => ({ teams, strategyIds: ids, rounds, seed: gameSeed }), registry);
  const perTeam = Array.from({ length: teams }, emptyTeam);
  match.onEvent = (ev) => {
    eventCounts[ev.type] = (eventCounts[ev.type] || 0) + 1;
    if (ev.type === 'roundStart') {
      const w = match.world;
      write({
        type: 'round', g, r: ev.round, mapSeed: ev.mapSeed, w: w.w, h: w.h, cells: Array.from(w.cells).join(''),
        tanks: w.tanks.map((t) => ({ id: t.id, team: t.team, strategy: t.strategy.id, x: r3(t.x), y: r3(t.y), h: r3(t.heading) })),
      });
      return;
    }
    if (ev.type === 'roundEnd') {
      // 回合结束把本回合各车计数累加到本场（perTeam）与全场（grand）
      for (const t of match.world.tanks) {
        const add = { shots: t.shots, hits: t.hits, kills: t.kills, deaths: t.deaths, wallHits: t.wallHits || 0, errors: t.errors };
        for (const bucket of [perTeam[t.team], grand[t.team]]) for (const k in add) bucket[k] += add[k];
      }
    }
    write({ type: 'event', g, ev: Object.fromEntries(Object.entries(ev).map(([k, v]) => [k, typeof v === 'number' ? r3(v) : v])) });
  };

  match.start();
  let steps = 0;
  const maxSteps = Math.round((CONFIG.round.timeLimit + CONFIG.round.countdown + 3.2 + 4) * rounds * 60) + 600;
  write(frameLine(match.world, g, match.round)); frames++;
  while (match.phase !== 'matchOver' && steps < maxSteps) {
    match.step(STEP); steps++;
    if (steps % every === 0) { write(frameLine(match.world, g, match.round)); frames++; }
  }
  write({ type: 'game', g, seed: gameSeed, scores: match.scores, kills: match.kills, teams: perTeam, finished: match.phase === 'matchOver' });
  progress(`比赛 ${g + 1}/${games} seed=${gameSeed} → 比分 ${match.scores.join(' : ')} | 击杀 ${match.kills.join(' : ')} | 候选 ${perTeam[0].shots} 发 ${perTeam[0].hits} 中 | ${steps} 步${match.phase === 'matchOver' ? '' : '（未结束）'}`);
}

const finish = () => {
  const totalErrors = grand.reduce((a, t) => a + t.errors, 0);
  const ms = Date.now() - t0;
  progress(`\n记录完成 → ${toStdout ? 'stdout' : outPath}`);
  progress(`  ${frames} 帧（${hz} Hz 目标，每 ${every} 步）  ${Object.values(eventCounts).reduce((a, b) => a + b, 0)} 条事件  耗时 ${ms} ms`);
  progress(`  事件：${Object.entries(eventCounts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join('  ')}`);
  progress(`  候选 ${cand.name}：${grand[0].shots} 发 ${grand[0].hits} 中（${grand[0].shots ? Math.round((grand[0].hits / grand[0].shots) * 100) : 0}%） 击杀 ${grand[0].kills} 阵亡 ${grand[0].deaths} 撞墙 ${grand[0].wallHits} 异常 ${grand[0].errors}`);
  process.exit(totalErrors ? 1 : 0);
};
if (toStdout) finish();
else out.end(finish);
