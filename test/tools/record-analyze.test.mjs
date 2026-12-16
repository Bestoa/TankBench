// tools/record.mjs → tools/analyze.mjs 链路：录制 NDJSON 的结构与可复现性、退出码；死亡报告的 JSON / 人类模式
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG } from '../../src/engine/config.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const run = (script, args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', cwd: ROOT, maxBuffer: 64 * 1024 * 1024 });
const readLines = (file) => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

// 对手：每步都显式返回零指令（th=tn=0）→ analyze 的"看见但静止"分类（命中前 1s 基本静止）
const IDLE = `export default { id: 'tb-idle0', name: '测试静止', create() { return { decide() { return { throttle: 0, turn: 0, aim: 0, fire: false }; } }; } };`;
// 候选抛异常：decide 每步抛出 → 引擎计错误、累计 60 次后不再调用
const THROWER = `export default { id: 'tb-thrower', name: '测试抛异常', create() { return { decide() { throw new Error('boom'); } }; } };`;

let dir, idleFile, throwerFile, recFile, rec2File, recRes, rec, rec2;
/** 录 1 场 1 回合（候选 cand 对静止对手，seed t）；返回 spawnSync 结果 */
const record = (cand, out, extra = []) => run('tools/record.mjs', [cand, '--vs', idleFile, '--games', '1', '--rounds', '1', '--seed', 't', '--hz', '20', '--out', out, ...extra]);

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'tb-test-'));
  idleFile = join(dir, 'idle0.js');
  throwerFile = join(dir, 'thrower.js');
  writeFileSync(idleFile, IDLE);
  writeFileSync(throwerFile, THROWER);
  recFile = join(dir, 'rec.ndjson');
  rec2File = join(dir, 'rec2.ndjson');
  recRes = record('example', recFile);
  record('example', rec2File);
  rec = readLines(recFile);
  rec2 = readLines(rec2File);
});
after(() => rmSync(dir, { recursive: true, force: true }));

// ---------------------------------------------------------------- record
test('record：退出码 0，stdout 打印逐场进度与输出文件路径', () => {
  assert.equal(recRes.status, 0, recRes.stderr);
  assert.match(recRes.stdout, /比赛 1\/1 seed=t-0 → 比分 1 : 0 \| 击杀 1 : 0/);
  assert.ok(recRes.stdout.includes(`记录完成 → ${recFile}`), '应打印输出文件的绝对路径');
});

test('record：每行都是 JSON；行类型 ⊆ {meta, round, frame, event, game}，首行 meta、末行 game', () => {
  assert.ok(rec.length > 10);
  assert.equal(rec[0].type, 'meta');
  assert.equal(rec[rec.length - 1].type, 'game');
  const types = new Set(rec.map((o) => o.type));
  for (const t of types) assert.ok(['meta', 'round', 'frame', 'event', 'game'].includes(t), `意外的行类型 ${t}`);
  assert.equal(rec.filter((o) => o.type === 'meta').length, 1);
});

test('record：meta 含 version 2、引擎参数快照（与 CONFIG 深相等）、策略表与设置', () => {
  const m = rec[0];
  assert.equal(m.version, 2);
  assert.equal(m.hz, 20);
  assert.equal(m.every, 3);                                   // round(60/20)
  assert.equal(m.obs, 'full');
  assert.equal(m.step, 1 / 60);
  assert.equal(m.teams, 2);
  assert.equal(m.rounds, 1);
  assert.equal(m.games, 1);
  assert.equal(m.seed, 't');
  assert.deepEqual(m.config, JSON.parse(JSON.stringify(CONFIG)));
  assert.equal(m.strategies.length, 2);
  const [cand, opp] = m.strategies;
  assert.equal(cand.role, 'candidate');
  assert.equal(cand.id, 'example');
  assert.equal(typeof cand.name, 'string');
  assert.ok(cand.file.endsWith(join('strategies', 'example.js')));
  assert.deepEqual(cand.params, {});
  assert.equal(opp.role, 'opponent');
  assert.equal(opp.id, 'tb-idle0');
  assert.equal(opp.name, '测试静止');
  assert.equal(opp.file, resolve(idleFile));
  assert.deepEqual(opp.params, {});
});

test('record：round 行记录地图尺寸、格子串与各车出生点', () => {
  const rounds = rec.filter((o) => o.type === 'round');
  assert.equal(rounds.length, 1);
  const r = rounds[0];
  assert.equal(r.g, 0);
  assert.equal(r.r, 1);
  assert.equal(r.mapSeed, 't-0#1');
  assert.equal(Number.isInteger(r.w) && Number.isInteger(r.h), true);
  assert.equal(r.cells.length, r.w * r.h);
  assert.match(r.cells, /^[012]+$/);
  assert.equal(r.tanks.length, 2);
  for (const [i, tk] of r.tanks.entries()) {
    assert.equal(tk.team, i);
    assert.equal(typeof tk.id, 'number');
    assert.equal(typeof tk.x, 'number');
    assert.equal(typeof tk.y, 'number');
  }
  assert.equal(r.tanks[0].strategy, 'example');
  assert.equal(r.tanks[1].strategy, 'tb-idle0');
});

test('record：frame 行含每辆坦克的真值 + cmd + obs，以及场上炮弹；时间单调不减', () => {
  const frames = rec.filter((o) => o.type === 'frame');
  assert.ok(frames.length > 100);
  let lastT = -1;
  for (const f of frames) {
    assert.equal(f.g, 0);
    assert.equal(f.r, 1);
    assert.ok(['countdown', 'running', 'over'].includes(f.st));
    assert.ok(f.t >= lastT, '帧时间应单调不减');
    lastT = f.t;
    assert.equal(f.tanks.length, 2);
    for (const tk of f.tanks) {
      for (const k of ['id', 'team', 'x', 'y', 'h', 'tu', 'v', 'hp', 'cd', 'blk', 'sh', 'hi', 'er']) assert.equal(typeof tk[k], 'number', `tanks.${k}`);
      assert.ok(tk.alive === 0 || tk.alive === 1);
    }
    for (const b of f.bullets) assert.equal(b.length, 7, '炮弹 [id,x,y,vx,vy,team,owner]');
  }
  // 首帧在倒计时、尚未决策：cmd 为 null、obs 未定义
  assert.equal(frames[0].st, 'countdown');
  assert.equal(frames[0].tanks[0].cmd, null);
  assert.equal(frames[0].tanks[0].obs, undefined);
  // 开打后的帧：cmd 七个字段、obs（full 模式）含 en/bl/snd/hit。
  // 注意：状态刚翻成 running 的那一帧（t = 0）引擎还没决策，cmd 也是 null——所以从第一帧 t > 0 开始检查
  const running = frames.filter((f) => f.st === 'running');
  assert.ok(running.length > 50);
  assert.equal(running[0].t, 0);
  assert.equal(running[0].tanks[0].cmd, null, 't = 0：刚开打、尚未决策');
  const first = running.find((f) => f.t > 0);
  assert.ok(first, '应有 t > 0 的帧');
  for (const tk of first.tanks) {
    assert.deepEqual(Object.keys(tk.cmd).sort(), ['aim', 'fire', 'label', 'moveTo', 'target', 'th', 'tn']);
    assert.deepEqual(Object.keys(tk.obs).sort(), ['bl', 'en', 'hit', 'snd']);
    assert.ok(Array.isArray(tk.obs.en) && Array.isArray(tk.obs.bl) && Array.isArray(tk.obs.snd));
  }
  assert.equal(first.tanks[1].cmd.th, 0);
  assert.equal(first.tanks[1].cmd.fire, 0);
});

test('record：event 行原样保存引擎事件（含 fire / hit / kill / roundEnd / matchEnd）', () => {
  const evs = rec.filter((o) => o.type === 'event');
  const types = new Set(evs.map((o) => o.ev.type));
  for (const t of ['matchStart', 'battleStart', 'fire', 'hit', 'kill', 'roundEnd', 'matchEnd']) assert.ok(types.has(t), `缺少事件 ${t}`);
  // roundStart 不作为 event 写出：它被转成了上面的 round 行（地图、出生点）
  assert.equal(types.has('roundStart'), false);
  for (const o of evs) {
    assert.equal(o.g, 0);
    assert.equal(typeof o.ev.type, 'string');
    if (typeof o.ev.t === 'number') assert.ok(Number.isFinite(o.ev.t));
  }
  const hit = evs.find((o) => o.ev.type === 'hit');
  assert.equal(hit.ev.team, 1);
  assert.equal(hit.ev.byTeam, 0);
  assert.equal(typeof hit.ev.bid, 'number');
  assert.equal(hit.ev.damage, CONFIG.tank.damage);
  const kill = evs.find((o) => o.ev.type === 'kill');
  assert.equal(kill.ev.victimTeam, 1);
  assert.equal(kill.ev.killerTeam, 0);
  assert.equal(kill.ev.cause, 'tank');
  const roundEnd = evs.find((o) => o.ev.type === 'roundEnd');
  assert.equal(roundEnd.ev.reason, 'elimination');
  assert.equal(roundEnd.ev.winner, 0);
});

test('record：game 行含比分、击杀与各队累计（发射/命中/击杀/阵亡/撞墙/异常）', () => {
  const g = rec[rec.length - 1];
  assert.equal(g.type, 'game');
  assert.equal(g.g, 0);
  assert.equal(g.seed, 't-0');
  assert.deepEqual(g.scores, [1, 0]);
  assert.deepEqual(g.kills, [1, 0]);
  assert.equal(g.finished, true);
  assert.equal(g.teams.length, 2);
  for (const tm of g.teams) assert.deepEqual(Object.keys(tm).sort(), ['deaths', 'errors', 'hits', 'kills', 'shots', 'wallHits']);
  assert.ok(g.teams[0].shots >= 1 && g.teams[0].hits >= 1, '候选（example）应有发射与命中');
  assert.equal(g.teams[0].errors, 0);
  assert.equal(g.teams[1].deaths, 1);
  assert.equal(g.teams[1].shots, 0);
});

test('record：同种子同策略录两次，除 meta.created 外逐行一致（可复现）', () => {
  assert.equal(rec.length, rec2.length);
  const strip = (o) => (o.type === 'meta' ? { ...o, created: undefined } : o);
  for (let i = 0; i < rec.length; i++) assert.deepEqual(strip(rec[i]), strip(rec2[i]), `第 ${i + 1} 行不一致`);
});

test('record：--out - 把 NDJSON 写到 stdout，进度（记录完成 → stdout）写到 stderr', () => {
  const r = spawnSync(process.execPath, ['tools/record.mjs', 'example', '--vs', idleFile, '--games', '1', '--rounds', '1', '--seed', 't', '--hz', '1', '--out', '-'], { encoding: 'utf8', cwd: ROOT, maxBuffer: 64 * 1024 * 1024 });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(lines[0].type, 'meta');
  assert.equal(lines[0].hz, 1);
  assert.equal(lines[0].every, 60);
  assert.equal(lines[lines.length - 1].type, 'game');
  assert.equal(r.stdout.includes('记录完成'), false);
  assert.ok(r.stderr.includes('记录完成 → stdout'));
});

test('record：候选策略每步抛异常 → 退出码 1，汇总里异常计数非零', () => {
  const out = join(dir, 'thrower.ndjson');
  const r = run('tools/record.mjs', [throwerFile, '--vs', 'example', '--games', '1', '--rounds', '1', '--seed', 't', '--hz', '1', '--out', out]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /异常 [1-9]\d*/);
  const g = readLines(out).find((o) => o.type === 'game');
  assert.ok(g.teams[0].errors >= 1);
});

test('record：对手加载失败 → 退出码 2 并打印"加载失败"', () => {
  const r = run('tools/record.mjs', ['example', '--vs', 'nope-xyz', '--out', join(dir, 'x.ndjson')]);
  assert.equal(r.status, 2);
  assert.match(r.stdout, /加载失败：.*找不到策略/);
});

// ---------------------------------------------------------------- analyze
test('analyze：--team 1 --json 输出受击报告：每发命中的分类与汇总', () => {
  const r = run('tools/analyze.mjs', [recFile, '--team', '1', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.file, recFile);
  assert.equal(j.hz, 20);
  assert.equal(j.obs, 'full');
  assert.equal(j.bulletSpeed, CONFIG.bullet.speed);
  assert.equal(j.sensorRange, CONFIG.sensor.range);
  assert.equal(j.reports.length, 1);
  const rep = j.reports[0];
  assert.equal(rep.team, 1);
  assert.equal(rep.strategy, 'tb-idle0');
  assert.equal(rep.rounds.length, 1);
  const rd = rep.rounds[0];
  assert.equal(rd.g, 0);
  assert.equal(rd.r, 1);
  assert.equal(rd.died, true);
  assert.equal(rd.kill.killerTeam, 0);
  assert.equal(rd.kill.cause, 'tank');
  assert.equal(rd.myShots, 0);
  assert.equal(rd.myHits, 0);
  assert.ok(rd.hits.length >= 1, '静止对手应至少被命中一发');
  for (const h of rd.hits) {
    assert.equal(h.byTeam, 0);
    assert.equal(typeof h.bid, 'number');
    assert.ok(h.fire && typeof h.fire.t === 'number', '应找到对应的发射事件');
    assert.ok(h.flight > 0);
    assert.equal(h.cat, 'idle');
    assert.equal(h.catName, '看见但静止');
    assert.equal(typeof h.hint, 'string');
  }
  // 结论与汇总
  assert.deepEqual(rd.verdict, [{ cat: 'idle', name: '看见但静止', n: rd.hits.length }]);
  assert.deepEqual(rep.summary, { rounds: 1, deaths: 1, hitsTaken: rd.hits.length, byCategory: { idle: rd.hits.length } });
  assert.ok(Array.isArray(rd.timeline) && rd.timeline.length >= 1);
});

test('analyze：人类模式输出"死亡报告"、受击明细、结论与排查建议', () => {
  const r = run('tools/analyze.mjs', [recFile, '--team', '1']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /死亡报告/);
  assert.match(r.stdout, /队伍 1：tb-idle0（测试静止）/);
  assert.match(r.stdout, /阵亡 t=/);
  assert.match(r.stdout, /被命中 \d+ 发/);
  assert.match(r.stdout, /结论：看见但静止×\d+/);
  assert.match(r.stdout, /优先排查：/);
});

test('analyze：--team 0 候选未受击——JSON 里 hits 为空，人类模式写"未受击"', () => {
  const rj = run('tools/analyze.mjs', [recFile, '--team', '0', '--json']);
  assert.equal(rj.status, 0, rj.stderr);
  const rep = JSON.parse(rj.stdout).reports[0];
  assert.equal(rep.team, 0);
  assert.equal(rep.strategy, 'example');
  assert.equal(rep.rounds.length, 1);
  const rd = rep.rounds[0];
  assert.equal(rd.died, false);
  assert.equal(rd.kill, null);
  assert.deepEqual(rd.hits, []);
  assert.equal(rd.verdict, null);
  assert.ok(rd.myShots >= 1 && rd.myHits >= 1, '候选的发射/命中数从事件统计');
  assert.deepEqual(rep.summary, { rounds: 1, deaths: 0, hitsTaken: 0, byCategory: {} });
  const rh = run('tools/analyze.mjs', [recFile, '--team', '0']);
  assert.equal(rh.status, 0, rh.stderr);
  assert.match(rh.stdout, /队伍 0：example（中性示例）/);
  assert.match(rh.stdout, /未受击/);
  assert.match(rh.stdout, /分类：—/);
});

test('analyze：--team all 每队一份报告', () => {
  const r = run('tools/analyze.mjs', [recFile, '--team', 'all', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  assert.deepEqual(j.reports.map((x) => x.team), [0, 1]);
  assert.deepEqual(j.reports.map((x) => x.summary.deaths), [0, 1]);
});

test('analyze：--team 超出队伍数 → 退出码 2 并提示', () => {
  const r = run('tools/analyze.mjs', [recFile, '--team', '99']);
  assert.equal(r.status, 2);
  assert.match(r.stdout, /--team 99 无效（日志共 2 队）/);
});

test('analyze：文件不存在 → 退出码 2 并打印"无法读取日志"', () => {
  const r = run('tools/analyze.mjs', [join(dir, 'nope.ndjson')]);
  assert.equal(r.status, 2);
  assert.match(r.stdout, /无法读取日志：/);
});

test('analyze：缺少文件参数 → 打印用法，退出码 2', () => {
  const r = run('tools/analyze.mjs', []);
  assert.equal(r.status, 2);
  assert.match(r.stdout, /^用法: node strategy-kit\/analyze\.mjs/);
});
