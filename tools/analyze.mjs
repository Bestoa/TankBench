#!/usr/bin/env node
// 日志分析：读 tools/record.mjs 产出的 NDJSON，回答"这辆车为什么死"。
// 对指定队伍输出：每回合受击时间线（每发命中：谁、从哪、多远、飞了多久、本队是否看见、有没有躲、为什么没躲开）、
// 结论与排查建议、命中前的逐帧窗口。--json 给机器读。格式与流程说明见 strategy-kit/RECORDING.md。
//
// 用法：node strategy-kit/analyze.mjs <x.ndjson> [--team N|all] [--round R] [--window 1.0] [--all-hits] [--json]     （kit 入口，推荐；本文件是实现，二者参数相同）
//   --team N     分析哪一队（默认 0，即 record 的候选队）；all = 每队都报告
//   --round R    只看第 R 回合（默认该队所有回合）
//   --window S   命中前逐帧窗口秒数（默认 1.0；0 = 不打印逐帧）。分类始终基于命中前 1s 的行为
//   --all-hits   每一发命中都打印逐帧（默认只打印致死一击）
//   --json       机器可读输出
// 退出码：0；文件读不了 → 2
import { readFileSync } from 'node:fs';

const argv = process.argv.slice(2);
const file = argv.find((a) => !a.startsWith('--'));
const opt = (name, def) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : def; };
const USAGE = '用法: node strategy-kit/analyze.mjs <x.ndjson> [--team N|all] [--round R] [--window 1.0] [--all-hits] [--json]';
if (!file) { console.log(USAGE); process.exit(2); }
const teamArg = opt('team', '0');
const roundArg = opt('round', null);
const W = Math.max(0, Number(opt('window', 1)));
const allHits = argv.includes('--all-hits');
const json = argv.includes('--json');

let lines;
try { lines = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); }
catch (e) { console.log('无法读取日志：' + ((e && e.message) || e)); process.exit(2); }

// ---------------------------------------------------------------- 索引
const meta = lines.find((o) => o.type === 'meta') || { version: 1, config: {}, strategies: [] };
const V2 = (meta.version || 1) >= 2;
const CONFIG = meta.config || {};
const B_SPEED = meta.config?.bullet?.speed ?? 14;
const B_LIFE = meta.config?.bullet?.life ?? 1.6;
const SENSOR = meta.config?.sensor?.range ?? 13;
const ANALYZE_W = 1.0;   // 分类用的行为窗口（命中前多少秒），与 --window（只控制逐帧打印）无关
const BRAIN_DEAD = 60;   // 与 world.js _think 的 `t.errors <= 60` 一致：超过后引擎不再调用 decide，坦克永久停车
const OBS_FULL = meta.obs === 'full';
const rounds = new Map(), frames = new Map(), events = [];
let curG = 0, curR = 0;
for (const o of lines) {
  if (o.type === 'round') { curG = o.g; curR = o.r; rounds.set(`${o.g}:${o.r}`, o); frames.set(`${o.g}:${o.r}`, []); }
  else if (o.type === 'frame' && o.st === 'running') frames.get(`${o.g}:${o.r}`)?.push(o);   // 只收 running 帧：倒计时/结束后 t 不前进，会污染窗口
  else if (o.type === 'event') events.push({ ...o.ev, g: o.g, r: curR });
}
const key = (g, r) => `${g}:${r}`;
const framesOf = (g, r) => frames.get(key(g, r)) || [];
const roundOf = (g, r) => rounds.get(key(g, r));
const tankOf = (f, team) => f?.tanks?.find((t) => t.team === team);
const parseBullet = (e) => (V2 ? { id: e[0], x: e[1], y: e[2], vx: e[3], vy: e[4], team: e[5], owner: e[6] } : { id: null, x: e[0], y: e[1], vx: e[2], vy: e[3], team: e[4], owner: e[5] });
const hyp = Math.hypot;
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const mode = (a) => { const c = {}; for (const x of a) c[x] = (c[x] || 0) + 1; return Object.entries(c).sort((x, y) => y[1] - x[1])[0]?.[0]; };
const r2 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const deg = (rad) => Math.round((rad * 180) / Math.PI);
const angDiff = (a, b) => { let d = b - a; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d; };
const yn = (v) => (v === null || v === undefined ? ' ? ' : v ? ' 是 ' : ' 否 ');
const f1 = (v) => (v === null || v === undefined ? '   -  ' : v.toFixed(1));
const f2 = (v) => (v === null || v === undefined ? '-' : v.toFixed(2));

function nearestFrame(fr, t) {
  if (!fr.length) return null;
  let lo = 0, hi = fr.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (fr[m].t < t) lo = m + 1; else hi = m; }
  if (lo > 0 && Math.abs(fr[lo - 1].t - t) < Math.abs(fr[lo].t - t)) lo--;
  return fr[lo];
}

/** 命中点周围 3×3 里有几格是墙（含边界），0~9；按命中时刻重建墙体 */
function wallsNear(g, r, x, y, t) {
  const rd = roundOf(g, r); if (!rd) return null;
  const cells = rd.cells.split('').map(Number);
  for (const e of events) if (e.type === 'wallBreak' && e.g === g && e.r === r && e.t <= t) cells[e.y * rd.w + e.x] = 0;
  const cx = Math.floor(x), cy = Math.floor(y); let n = 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const X = cx + dx, Y = cy + dy;
    if (X < 0 || Y < 0 || X >= rd.w || Y >= rd.h || cells[Y * rd.w + X]) n++;
  }
  return n;
}

/** 命中对应的发射事件：优先按炮弹 id；旧格式按几何（同射手、寿命内、直线距离 ≈ 速度×时间） */
function findFire(hit) {
  const cands = events.filter((e) => e.type === 'fire' && e.g === hit.g && e.r === hit.r && e.owner === hit.byId);
  if (hit.bid != null) { const f = cands.find((e) => e.bid === hit.bid); if (f) return f; }
  let best = null, bestErr = Infinity;
  for (const f of cands) {
    const dt = hit.t - f.t; if (dt < -1e-3 || dt > B_LIFE + 0.05) continue;
    const err = Math.abs(hyp(hit.x - f.x, hit.y - f.y) - B_SPEED * dt);
    if (err < bestErr) { bestErr = err; best = f; }
  }
  return bestErr < 0.5 ? best : null;
}

/** 某帧里这颗炮弹的真值（V2 按 id；旧格式按预测位置就近） */
function bulletInFrame(frame, fire) {
  if (!frame || !fire) return null;
  const bs = (frame.bullets || []).map(parseBullet);
  if (V2 && fire.bid != null) return bs.find((b) => b.id === fire.bid) || null;
  const dt = frame.t - fire.t, px = fire.x + Math.cos(fire.angle) * B_SPEED * dt, py = fire.y + Math.sin(fire.angle) * B_SPEED * dt;
  let best = null, bd = 0.3;
  for (const b of bs) { if (b.owner !== fire.owner) continue; const d = hyp(b.x - px, b.y - py); if (d < bd) { bd = d; best = b; } }
  return best;
}

/** [t0, t1] 内该队的行为统计（基于逐帧 cmd 与真值） */
function behavior(fr, T, t0, t1) {
  const fs = fr.filter((x) => x.t >= t0 - 1e-6 && x.t <= t1 + 1e-6 && tankOf(x, T));
  const st = fs.map((x) => tankOf(x, T));
  const isDodge = (p) => /躲/.test(p.cmd?.label ?? '');
  let dodgeLead = null; for (let i = 0; i < fs.length; i++) if (isDodge(st[i])) { dodgeLead = t1 - fs[i].t; break; }
  const a = st[0], b = st[st.length - 1];
  return {
    n: fs.length, t0: fs[0]?.t ?? null, t1: fs[fs.length - 1]?.t ?? null,
    label: mode(st.map((p) => p.cmd?.label ?? '(无)')),
    dodgeFrac: mean(st.map((p) => (isDodge(p) ? 1 : 0))), dodgeLead,
    idleFrac: mean(st.map((p) => (p.cmd && p.cmd.th === 0 && p.cmd.tn === 0 ? 1 : 0))),
    cmdNullFrac: mean(st.map((p) => (p.cmd ? 0 : 1))),
    errors: (st[st.length - 1]?.er ?? 0) - (st[0]?.er ?? 0),          // 窗口内 decide 抛异常次数（累计值之差）
    brainDead: (st[st.length - 1]?.er ?? 0) > BRAIN_DEAD,
    meanTh: mean(st.map((p) => p.cmd?.th ?? 0)), meanTn: mean(st.map((p) => p.cmd?.tn ?? 0)),
    meanV: mean(st.map((p) => Math.abs(p.v ?? 0))), meanBlk: mean(st.map((p) => p.blk ?? 0)),
    headingChange: st.length ? Math.abs(angDiff(a.h, b.h)) : 0,
    displacement: st.length ? hyp(b.x - a.x, b.y - a.y) : 0,
    meanEnemies: mean(st.map((p) => (Array.isArray(p.obs?.en) ? p.obs.en.length : 0))),
  };
}

// ---------------------------------------------------------------- 单发命中分析
const CAT_NAME = {
  error: '策略异常停车', stuck: '被墙卡住', blind: '炮弹未进入感知', idle: '看见但静止', no_dodge: '看见但没躲',
  close: '距离太近来不及', late: '躲晚了', slow: '躲了没躲开', unknown: '无法判断',
};
const HINT = {
  error: 'cmd 为空：decide 抛异常后被引擎停车（同一车累计 60 次异常后不再调用）→ 先看 event.error 修异常，再谈其他',
  stuck: '顶着墙（blocked≈1）：被卡住时转向无效 → 导航卡住要倒车/换路（api.steerTo 自带倒车逻辑，检查是否被自己的分支覆盖）；贴墙时先离开墙再躲',
  idle: '命中前 1 秒基本静止（th=tn=0）：停车时被瞄准/贴近 → 开火分支也要给移动指令（边打边动），进驻/等待时加周期性位移；别在开阔地停着',
  blind: `炮弹没进过感知（炮弹射程 ${Math.round(B_SPEED * B_LIFE)} 格 > 感知 ${SENSOR} 格，远距离冷枪），或进入感知不足 0.25s → 少停留、贴掩体、保持横向移动；听到枪声（obs.sounds）就该机动`,
  no_dodge: '炮弹可见却没有躲闪动作：api.dodge 没触发或被更低优先级分支覆盖 → 把 dodge 放在 decide 最高优先级；threats 的 radius(0.9)/horizon(0.75) 是否太保守；也可以一看到 obs.bullets 就先横移',
  close: '近距离（<4 格）被命中，炮弹 0.3s 内到达，怎么转都来不及 → 拉开交战距离（demo-attack 保持 2.5~6 格）；被贴近时先侧移/倒车再还击',
  late: '开始躲闪距命中 <0.35s：反应太晚 → horizon 0.75 提到 1.0~1.2；别等"威胁判定"成立，看到弹道指向自己附近就先动',
  slow: '有躲闪动作仍被命中：转向 2.8 rad/s、加速 10 格/s² 不够快，或躲的方向与弹道夹角太小 → 往垂直于弹道的方向躲；背对弹道时倒车；边转边加速而不是先转正再走',
  unknown: '日志 obs 模式不是 full，无法判断炮弹可见性与射手视线 → 用 node tools/record.mjs … --obs full 重录',
};

function analyzeHit(hit) {
  const { g, r } = hit, T = hit.team, S = hit.byTeam;
  const fr = framesOf(g, r);
  const fire = findFire(hit);
  const flight = fire ? hit.t - fire.t : null;
  const fFrame = fire ? nearestFrame(fr, fire.t) : null;
  const vAtFire = tankOf(fFrame, T);
  const distAtFire = fire && vAtFire ? hyp(vAtFire.x - fire.x, vAtFire.y - fire.y) : null;
  const enAtFire = vAtFire?.obs && Array.isArray(vAtFire.obs.en) ? vAtFire.obs.en.find((e) => e.team === S) : undefined;
  const shooterVisible = enAtFire !== undefined ? !!enAtFire : null;

  // 炮弹在本队 obs.bullets 里出现了多久；是否听到枪声
  let seen = 0, total = 0, firstSeen = null, heard = null;
  if (fire && OBS_FULL) {
    for (const x of fr) {
      if (x.t < fire.t - 1e-6) continue; if (x.t > hit.t + 1e-6) break;
      const tb = bulletInFrame(x, fire); if (!tb) continue; total++;
      const obs = tankOf(x, T)?.obs;
      if (Array.isArray(obs?.bl) && obs.bl.some((b) => b.team === S && hyp(b.x - tb.x, b.y - tb.y) < 0.06)) { seen++; if (firstSeen === null) firstSeen = x.t; }
      if (heard === null && Array.isArray(obs?.snd) && obs.snd.some((s) => Math.abs(s.t - fire.t) < 0.002)) heard = x.t;
    }
  }
  const seenFor = firstSeen === null ? 0 : hit.t - firstSeen;
  const pre = behavior(fr, T, hit.t - ANALYZE_W, hit.t);            // 命中前 1s 的整体行为（停车/被挡/异常）
  const vis = firstSeen !== null ? behavior(fr, T, firstSeen, hit.t) : null;   // 炮弹可见期间的反应
  const react = vis || pre;
  const atHit = tankOf(nearestFrame(fr, hit.t), T);

  // 分类顺序 = 先问"被打之前在干什么"，再问"距离来不来得及"，最后问"看见后有没有反应"
  let cat;
  if ((pre.errors > 0 || pre.brainDead) && pre.idleFrac > 0.5) cat = 'error';
  else if (pre.meanBlk > 0.5) cat = 'stuck';
  else if (pre.idleFrac > 0.8) cat = 'idle';
  else if (distAtFire != null && distAtFire < 4) cat = 'close';
  else if (!OBS_FULL || !fire) cat = 'unknown';
  else if (seen === 0 || seenFor < 0.25) cat = 'blind';
  else if (!(react.dodgeFrac >= 0.3 || (react.headingChange > 0.4 && react.displacement > 0.5))) cat = 'no_dodge';
  else if (react.dodgeLead != null && react.dodgeLead < 0.35) cat = 'late';
  else cat = 'slow';

  return {
    t: hit.t, hp: hit.hp, byTeam: S, bid: hit.bid ?? fire?.bid ?? null, x: hit.x, y: hit.y,
    fire: fire ? { t: fire.t, x: fire.x, y: fire.y, angle: fire.angle } : null, flight: r2(flight), distAtFire: r2(distAtFire),
    shooterVisible, shooterSeenDist: r2(enAtFire?.dist),
    bullet: { seenFrames: seen, framesInFlight: total, seenFor: r2(seenFor), heardShot: total ? heard !== null : null },
    pre, react: vis ? { ...vis, window: 'visible' } : { ...pre, window: 'pre' },
    wallsNear: wallsNear(g, r, hit.x, hit.y, hit.t),
    victimAtHit: atHit ? { x: atHit.x, y: atHit.y, v: atHit.v, blk: atHit.blk } : null,
    cat, catName: CAT_NAME[cat], hint: HINT[cat],
  };
}

// ---------------------------------------------------------------- 回合报告
function reportRound(T, g, r, print) {
  const fr = framesOf(g, r);
  const hits = events.filter((e) => e.type === 'hit' && e.team === T && e.g === g && e.r === r);
  const kill = events.find((e) => e.type === 'kill' && e.victimTeam === T && e.g === g && e.r === r);
  const victimId = hits[0]?.id ?? roundOf(g, r)?.tanks?.find((t) => t.team === T)?.id;
  const myShots = events.filter((e) => e.type === 'fire' && e.owner === victimId && e.g === g && e.r === r).length;
  const myHits = events.filter((e) => e.type === 'hit' && e.byTeam === T && e.g === g && e.r === r).length;
  const row = { g, r, died: !!kill, kill: kill ? { t: kill.t, x: kill.x, y: kill.y, killerTeam: kill.killerTeam, killerStrategy: kill.killerStrategy, cause: kill.cause ?? 'tank' } : null, myShots, myHits, hits: [], timeline: [], verdict: null };
  const zoneKill = !!kill && kill.killerTeam === null;
  const zoneHint = `锁圈淘汰：圈外每秒掉血致死 → 关注 obs.zone.r / self.inZone，收缩开始（${Math.round(CONFIG.zone?.hold ?? 35)}s）后往圈心或圈内掩体靠，别固守边缘死角`;

  print(`\n${'─'.repeat(90)}`);
  print(`第 ${r} 回合（第 ${g + 1} 场）  队伍 ${T}：${kill ? `阵亡 t=${kill.t.toFixed(2)}  位置 (${kill.x}, ${kill.y})  击杀者 ${zoneKill ? '锁圈（圈外掉血）' : `队伍${kill.killerTeam}（${kill.killerStrategy}）`}` : hits.length ? `受击 ${hits.length} 发，存活` : '未受击'}`);
  if (!hits.length) { if (zoneKill) print(`  结论：${zoneHint}`); return row; }
  const lastEr = (() => { for (let i = fr.length - 1; i >= 0; i--) { const p = tankOf(fr[i], T); if (p) return p.er ?? 0; } return 0; })();
  print(`  本回合本队开火 ${myShots} 发、命中 ${myHits} 发；被命中 ${hits.length} 发${OBS_FULL ? '' : '（obs 非 full，可见性无法判断）'}${lastEr ? `；策略异常 ${lastEr} 次${lastEr > BRAIN_DEAD ? '（已超 60 次，引擎不再调用 decide）' : ''}` : ''}`);
  print('  受击明细：');
  print('    #    t     hp  射手   弹#   飞行s  发射距离  射手可见  炮弹可见s(帧)  听到枪声  躲避%(窗口)  躲闪提前s  被挡  贴墙  分类');
  hits.forEach((h, i) => {
    const a = analyzeHit(h); row.hits.push(a);
    print(`   ${String(i + 1).padStart(2)}  ${h.t.toFixed(2).padStart(6)}  ${String(h.hp).padStart(4)}  队${h.byTeam}  #${String(a.bid ?? '?').padStart(3)}  ${f2(a.flight).padStart(6)}  ${f1(a.distAtFire).padStart(8)}  ${yn(a.shooterVisible)}      ${f2(a.bullet.seenFor).padStart(5)} (${String(a.bullet.seenFrames).padStart(2)}/${String(a.bullet.framesInFlight).padStart(2)})      ${yn(a.bullet.heardShot)}   ${String(Math.round(a.react.dodgeFrac * 100)).padStart(3)}%(${a.react.window === 'visible' ? '弹可见期' : '前1s '})  ${f2(a.react.dodgeLead).padStart(7)}   ${f2(a.pre.meanBlk).padStart(4)}  ${String(a.wallsNear ?? '?').padStart(4)}  ${a.catName}`);
  });

  // 行为时间线：label 每次变化记一笔，只显示阵亡前最后 25 次变化
  let last = null;
  for (const x of fr) {
    const p = tankOf(x, T); if (!p) continue;
    const lb = p.alive ? (p.cmd?.label ?? '(无)') : '(阵亡)';
    if (lb !== last) { row.timeline.push({ t: x.t, label: lb }); last = lb; }
  }
  print(`  行为时间线（label 变化，最后 ${Math.min(25, row.timeline.length)} 次）：` + row.timeline.slice(-25).map((e) => `${e.t.toFixed(1)}s ${e.label}`).join(' → '));
  // 策略自己的 api.log：把它"当时在想什么"和受击时间线放在一起看
  const myLogs = events.filter((e) => e.type === 'log' && e.team === T && e.g === g && e.r === r && (!kill || e.t <= kill.t + 1e-6));
  if (myLogs.length) {
    const merged = [];
    for (const e of myLogs) { const l = merged[merged.length - 1]; if (l && l.msg === e.message) l.n++; else merged.push({ t: e.t, msg: e.message, n: 1 }); }
    row.logs = merged;
    print(`  本队 api.log（${kill ? '阵亡前' : '本回合'} ${myLogs.length} 条，连续相同已合并，显示最后 ${Math.min(12, merged.length)} 条）：` + merged.slice(-12).map((l) => `${l.t.toFixed(1)}s ${l.msg}${l.n > 1 ? `×${l.n}` : ''}`).join(' → '));
  } else if (!OBS_FULL) { /* nothing */ } else print('  本队 api.log：无（策略里可用 api.log() 在关键分支打点，这里会按时间列出来）');

  // 结论
  if (zoneKill) print(`  注意：最后一击来自锁圈——${zoneHint}`);
  const cats = {}; for (const a of row.hits) cats[a.cat] = (cats[a.cat] || 0) + 1;
  const order = Object.entries(cats).sort((a, b) => b[1] - a[1]);
  row.verdict = order.map(([c, n]) => ({ cat: c, name: CAT_NAME[c], n }));
  print(`  结论：${order.map(([c, n]) => `${CAT_NAME[c]}×${n}`).join('，')}`);
  for (const [c] of order) print(`   • ${HINT[c]}`);

  // 逐帧窗口
  if (W > 0) {
    const targets = allHits ? hits : [hits[hits.length - 1]];
    for (const h of targets) {
      const idx = hits.indexOf(h), a = row.hits[idx];
      print(`\n  ── 命中 #${idx + 1}（t=${h.t.toFixed(2)}，${a.catName}）前 ${W}s 逐帧 ──${a.fire ? `  炮弹 #${a.bid} 于 t=${a.fire.t.toFixed(2)} 从 (${a.fire.x}, ${a.fire.y}) 发射，发射时距本队 ${f1(a.distAtFire)} 格` : ''}`);
      print('      t    hp  label      th    tn     v   blk   h°  #en  #bl  本弹距离  弹来向°');
      for (const x of fr.filter((x) => x.t >= h.t - W - 1e-6 && x.t <= h.t + 1e-6)) {
        const p = tankOf(x, T); if (!p) continue;
        const tb = bulletInFrame(x, a.fire ? { ...a.fire, bid: a.bid, owner: h.byId } : null);
        const rel = tb ? deg(angDiff(p.h, Math.atan2(tb.y - p.y, tb.x - p.x))) : null;
        const obs = p.obs;
        print(`    ${x.t.toFixed(2).padStart(6)}  ${String(Math.ceil(p.hp)).padStart(4)}  ${(p.cmd?.label ?? '(无)').padEnd(8)}  ${f2(p.cmd?.th).padStart(5)}  ${f2(p.cmd?.tn).padStart(5)}  ${f1(p.v).padStart(5)}  ${f2(p.blk).padStart(5)}  ${String(deg(p.h)).padStart(4)}  ${String(Array.isArray(obs?.en) ? obs.en.length : '-').padStart(4)}  ${String(Array.isArray(obs?.bl) ? obs.bl.length : '-').padStart(4)}   ${f1(tb ? hyp(tb.x - p.x, tb.y - p.y) : null).padStart(7)}   ${rel === null ? '-' : String(rel).padStart(4)}`);
      }
    }
  }
  return row;
}

// ---------------------------------------------------------------- 主流程
const print = json ? () => {} : console.log;
const data = { file, hz: meta.hz, obs: meta.obs, bulletSpeed: B_SPEED, sensorRange: SENSOR, reports: [] };
const teamList = teamArg === 'all' ? Array.from({ length: meta.teams || 2 }, (_, i) => i) : [Number(teamArg)];
const keys = [...rounds.keys()].map((k) => k.split(':').map(Number)).filter(([, r]) => roundArg === null || r === Number(roundArg)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
if (!keys.length) { console.log('日志里没有符合条件的回合'); process.exit(0); }

for (const T of teamList) {
  if (Number.isNaN(T) || T < 0 || T >= (meta.teams || 2)) { console.log(`--team ${teamArg} 无效（日志共 ${meta.teams} 队）`); process.exit(2); }
  const sid = roundOf(...keys[0])?.tanks?.find((t) => t.team === T)?.strategy ?? '?';
  const sname = meta.strategies?.find((s) => s.id === sid)?.name ?? '';
  print(`\n${'═'.repeat(90)}\n死亡报告  ${file}\n队伍 ${T}：${sid}${sname ? `（${sname}）` : ''}   采样 ${meta.hz} Hz   obs=${meta.obs}   炮弹 ${B_SPEED} 格/s · 射程 ${Math.round(B_SPEED * B_LIFE)} 格 · 感知 ${SENSOR} 格\n${'═'.repeat(90)}`);
  const rep = { team: T, strategy: sid, rounds: [] };
  for (const [g, r] of keys) rep.rounds.push(reportRound(T, g, r, print));
  const deaths = rep.rounds.filter((x) => x.died).length, totalHits = rep.rounds.reduce((a, x) => a + x.hits.length, 0);
  const agg = {}; for (const x of rep.rounds) for (const h of x.hits) agg[h.cat] = (agg[h.cat] || 0) + 1;
  const order = Object.entries(agg).sort((a, b) => b[1] - a[1]);
  rep.summary = { rounds: rep.rounds.length, deaths, hitsTaken: totalHits, byCategory: Object.fromEntries(order) };
  print(`\n${'─'.repeat(90)}\n汇总：${rep.rounds.length} 回合，阵亡 ${deaths} 次，被命中 ${totalHits} 发；分类：${order.map(([c, n]) => `${CAT_NAME[c]}×${n}`).join('，') || '—'}`);
  if (order.length) print(`优先排查：${HINT[order[0][0]]}`);
  print('（分类为启发式，结合上方逐帧窗口判断；流程见 strategy-kit/RECORDING.md）');
  data.reports.push(rep);
}
if (json) console.log(JSON.stringify(data, null, 1));
