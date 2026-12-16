import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../../src/engine/match.js';
import { idle, scripted, run, runUntil, clearArena, place, tank, ofType, lastOf, DT, SEC } from '../helpers.mjs';
import { CONFIG } from '../../src/engine/config.js';

const T = CONFIG.tank;
const ROUND_GAP = 3.2;

/** 构造一局比赛：默认 3 回合、双方 idle；events 收集所有事件 */
function mk({ settings = {}, specs } = {}) {
  const list = specs ?? [idle('a'), idle('b')];
  const registry = new Map(list.map((s) => [s.id, s]));
  const events = [];
  const calls = { n: 0 };
  const match = new Match(() => { calls.n++; return { teams: list.length, strategyIds: list.map((s) => s.id), rounds: 3, seed: 'm', ...settings }; }, registry);
  match.onEvent = (ev) => events.push(ev);
  return { match, events, calls };
}
/** 跑到某个阶段，返回步数 */
const until = (match, phase, maxSec = 30) => runUntil(match, (m) => m.phase === phase, maxSec, phase);
/** 让当前回合立刻结束：winner 队以外的坦克全部标记阵亡（直接改状态，绕过引擎规则） */
function forceEnd(match, winner) {
  for (const t of match.world.tanks) if (t.team !== winner) { t.alive = false; t.hp = 0; }
  match.step(DT);
}

test('match：start —— 快照设置、matchStart / roundStart 事件、比分清零', () => {
  const { match, events, calls } = mk({ settings: { seed: 'abc', rounds: 2 } });
  assert.equal(match.phase, 'idle');
  match.start();
  assert.equal(calls.n, 1, '设置在 start 时取一次快照');
  assert.deepEqual([match.settings.teams, match.settings.rounds, match.settings.seed], [2, 2, 'abc']);
  assert.equal(match.phase, 'countdown');
  assert.equal(match.round, 1);
  assert.deepEqual(match.scores, [0, 0]);
  assert.deepEqual(match.kills, [0, 0]);
  assert.deepEqual(match.history, []);
  assert.equal(match.world.tanks.length, 2);
  assert.deepEqual(events.map((e) => e.type), ['matchStart', 'roundStart']);
  assert.deepEqual([events[0].teams, events[0].rounds, events[0].seed], [2, 2, 'abc']);
  assert.deepEqual([events[1].round, events[1].rounds, events[1].mapSeed], [1, 2, 'abc#1']);
  assert.deepEqual(match.standings.map((s) => s.team), [0, 1], '全 0 时按队伍号稳定排序');
  match.start();
  assert.equal(calls.n, 2, '重新开始再取一次');
  assert.equal(match.round, 1);
});

test('match：回合结束计分、记录历史、3.2 秒后换图进入下一回合、打满回合数后 matchOver', () => {
  const { match, events } = mk();
  match.start();
  runUntil(match, (m) => m.world.state === 'running', 5, '开打');
  forceEnd(match, 0);
  assert.equal(match.phase, 'roundOver');
  assert.deepEqual(match.scores, [1, 0]);
  assert.deepEqual(match.history, [{ round: 1, winner: 0, reason: 'elimination' }]);
  const re = lastOf(events, 'roundEnd');
  assert.deepEqual([re.winner, re.reason, re.round, re.scores], [0, 'elimination', 1, [1, 0]], 'roundEnd 事件带回合号与比分快照');
  const world1 = match.world;
  run(match, Math.round(ROUND_GAP * SEC) - 2);
  assert.equal(match.round, 1, '3.2 秒内不换图');
  run(match, 3);
  assert.equal(match.round, 2);
  assert.equal(match.phase, 'countdown');
  assert.notEqual(match.world, world1, '新回合是新世界');
  assert.deepEqual(match.scores, [1, 0], '比分跨回合保留');
  assert.equal(lastOf(events, 'roundStart').mapSeed, 'm#2');
  assert.deepEqual(match.world.tanks.map((t) => t.hp), [T.maxHp, T.maxHp], '坦克重置');
  runUntil(match, (m) => m.world.state === 'running', 5, '开打');
  forceEnd(match, null);
  assert.equal(match.phase, 'roundOver');
  assert.deepEqual(match.scores, [1, 0], '平局不加分');
  assert.deepEqual(match.history[1], { round: 2, winner: null, reason: 'elimination' });
  run(match, Math.round(ROUND_GAP * SEC) + 2);
  assert.equal(match.round, 3);
  runUntil(match, (m) => m.world.state === 'running', 5, '开打');
  forceEnd(match, 1);
  assert.deepEqual(match.scores, [1, 1]);
  const before = events.length;
  run(match, Math.round(ROUND_GAP * SEC) + 2);
  assert.equal(match.phase, 'matchOver');
  const me = lastOf(events, 'matchEnd');
  assert.ok(me, '应有 matchEnd');
  assert.deepEqual(me.scores, [1, 1]);
  assert.deepEqual(me.standings.map((s) => s.team), [0, 1], '同分同杀按队伍号');
  assert.equal(typeof me.t, 'number', 'matchEnd 带战斗时间（HUD 用它记战报）');
  run(match, 300);
  assert.equal(events.length, before + 1, '比赛结束后不再产生事件（只有那一条 matchEnd）');
  assert.equal(match.round, 3);
});

test('match：击杀数从 kill 事件累计（锁圈淘汰不记功）、standings 先比分后击杀', () => {
  const { match, events } = mk({ specs: [scripted('a', () => ({ throttle: 0, fire: true, aim: 0 })), idle('b')] });
  match.start();
  clearArena(match.world);
  place(match.world, 0, 10.5, 10.5);
  place(match.world, 1, 13.5, 10.5, { hp: T.damage });
  until(match, 'roundOver', 5);
  assert.deepEqual(match.kills, [1, 0], 'a 击毁 b');
  assert.deepEqual(match.scores, [1, 0]);
  assert.equal(ofType(events, 'kill').length, 1);
  // 直接改比分/击杀验证排序：同分时击杀多者在前
  match.scores = [1, 1];
  match.kills = [0, 2];
  assert.deepEqual(match.standings.map((s) => s.team), [1, 0]);
  match.scores = [0, 3];
  assert.deepEqual(match.standings.map((s) => s.team), [1, 0]);
  match.scores = [5, 1];
  assert.deepEqual(match.standings[0].team, 0);
  assert.deepEqual(match.standings[0], { team: 0, score: 5, kills: 0 });
});

test('match：restartRound 保留比分、同一回合换图（variant 计入地图种子）', () => {
  const { match, events } = mk();
  match.start();
  runUntil(match, (m) => m.world.state === 'running', 5, '开打');
  forceEnd(match, 1);
  assert.deepEqual(match.scores, [0, 1]);
  const firstSeed = match.world.mapSeed;
  match.restartRound();
  assert.equal(match.round, 1, '还是第 1 回合');
  assert.equal(match.phase, 'countdown');
  assert.deepEqual(match.scores, [0, 1], '比分保留');
  assert.equal(match.world.mapSeed, 'm#1v1');
  assert.notEqual(match.world.mapSeed, firstSeed);
  assert.equal(match.history.length, 1, '历史不改写');
  match.restartRound();
  assert.equal(match.world.mapSeed, 'm#1v2');
  assert.equal(lastOf(events, 'roundStart').round, 1);
});

test('match：未知策略 id 在开局时抛错；同一个策略对象给两队用时各自 create', () => {
  const spec = idle('solo');
  const m = new Match(() => ({ teams: 2, strategyIds: ['solo', 'ghost'], rounds: 1, seed: 'x' }), new Map([['solo', spec]]));
  assert.throws(() => m.start(), /未知策略: ghost/);
  let creates = 0;
  const shared = scripted('shared', () => undefined, { onCreate: () => { creates++; } });
  const m2 = new Match(() => ({ teams: 3, strategyIds: ['shared', 'shared', 'shared'], rounds: 1, seed: 'y' }), new Map([['shared', shared]]));
  const events = [];
  m2.onEvent = (ev) => events.push(ev);
  m2.start();
  assert.equal(creates, 3, '每辆坦克各自 create，记忆互不共享');
  assert.ok(m2.world.tanks.every((t) => t.strategy === shared));
  assert.notEqual(m2.world.tanks[0].brain, m2.world.tanks[1].brain);
});

test('match：示例策略内战 2 回合能完整结束，且同种子结果可复现', async () => {
  const { loadStrategySpec } = await import('../../tools/lib/strategies.mjs');
  const spec = await loadStrategySpec('example', { quiet: true });
  const play = () => {
    const events = [];
    const match = new Match(() => ({ teams: 2, strategyIds: ['example', 'example'], rounds: 2, seed: 'repro' }), new Map([['example', spec]]));
    match.onEvent = (ev) => events.push(ev);
    match.start();
    let steps = 0;
    const maxSteps = Math.round((CONFIG.round.timeLimit + CONFIG.round.countdown + ROUND_GAP + 4) * 2 * 60) + 600;
    while (match.phase !== 'matchOver' && steps++ < maxSteps) match.step(DT);
    return { phase: match.phase, scores: match.scores, kills: match.kills, errors: ofType(events, 'error').length, steps };
  };
  const a = play(), b = play();
  assert.equal(a.phase, 'matchOver', `比赛应在步数上限内结束（用了 ${a.steps} 步）`);
  assert.equal(a.errors, 0);
  assert.deepEqual([a.scores, a.kills], [b.scores, b.kills], '同种子同策略 → 同结果');
  assert.ok(a.steps < 2 * 200 * SEC);
});
