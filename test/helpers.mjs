// 测试共用工具：脚本化策略、世界构造与步进、竞技场改造、事件收集、静音。
// 约定：所有测试用 node:test + node:assert/strict，零依赖；每个测试文件可独立运行：
//   node --test test/engine/world.test.mjs
import { World } from '../src/engine/world.js';
import { CONFIG, STEP } from '../src/engine/config.js';
import { EMPTY, BRICK, STEEL } from '../src/engine/map.js';
import { observe } from '../src/engine/sensor.js';

export const SEC = 60;            // 每秒步数（60 Hz）
export const DT = STEP;

/**
 * 脚本化策略：fn(obs, api, mem) 返回 cmd（undefined = 空指令）。mem 在一辆坦克的一个回合内共享。
 * onCreate(api, params, mem) 在 create 时调用（可用来统计 create 次数、模拟 create 失败）。
 */
export function scripted(id, fn, { name = id, params, onCreate } = {}) {
  return {
    id, name, description: '', params: params ?? {}, source: `test:${id}`,
    create(api, p) { const mem = {}; if (onCreate) onCreate(api, p, mem); return { decide(obs) { return fn(obs, api, mem); } }; },
  };
}
/** 什么都不做的策略 */
export const idle = (id = 'idle') => scripted(id, () => undefined);
/** 永远向前开、每帧开火 */
export const charger = (id = 'charger') => scripted(id, () => ({ throttle: 1, turn: 0, aim: 0, fire: true }));

/** 构造世界并收集事件。strategies 默认每队一个 idle（id 互不相同）。返回 { world, events } */
export function makeWorld({ teams = 2, strategies, seed = 'test', round = 1, variant = 0 } = {}) {
  const specs = strategies ?? Array.from({ length: teams }, (_, i) => idle(`idle-${i}`));
  if (specs.length !== teams) throw new Error(`需要 ${teams} 个策略，收到 ${specs.length}`);
  const events = [];
  const world = new World({ teams, strategyObjs: specs, seed, round, variant, onEvent: (ev) => events.push(ev) });
  return { world, events };
}

export function run(world, steps) { for (let i = 0; i < steps; i++) world.step(STEP); return world; }
export function runSec(world, seconds) { return run(world, Math.round(seconds * SEC)); }

/** 跑到 pred(world) 为真；超时抛错。返回用掉的步数 */
export function runUntil(world, pred, maxSec = 30, what = 'condition') {
  const max = Math.round(maxSec * SEC);
  let n = 0;
  while (!pred(world)) {
    if (n >= max) throw new Error(`runUntil 超时：${what}（${maxSec}s）`);
    world.step(STEP); n++;
  }
  return n;
}
/** 跳过开场倒计时：停在 battleStart 之后、第一次决策之前（battleTime = 0） */
export function startBattle(world) { runUntil(world, (w) => w.state === 'running', 5, 'battleStart'); return world; }

// ---------------------------------------------------------------- 竞技场改造
/** 清空竞技场：只留外框钢墙（brickHp 同步清零） */
export function clearArena(world) {
  const { w, h } = world;
  world.cells.fill(EMPTY);
  for (let x = 0; x < w; x++) { world.cells[x] = STEEL; world.cells[(h - 1) * w + x] = STEEL; }
  for (let y = 0; y < h; y++) { world.cells[y * w] = STEEL; world.cells[y * w + w - 1] = STEEL; }
  world.brickHp.fill(0);
  return world;
}
export function setCell(world, x, y, v) {
  const i = y * world.w + x;
  world.cells[i] = v;
  world.brickHp[i] = v === BRICK ? CONFIG.map.brickHp : 0;
  return world;
}
export function wallRow(world, x0, x1, y, v = STEEL) { for (let x = x0; x <= x1; x++) setCell(world, x, y, v); return world; }
export function wallCol(world, y0, y1, x, v = STEEL) { for (let y = y0; y <= y1; y++) setCell(world, x, y, v); return world; }
export const cellAt = (world, x, y) => world.cells[y * world.w + x];

// ---------------------------------------------------------------- 坦克
export const tank = (world, team) => world.tanks.find((t) => t.team === team);
/** 把某队坦克摆到指定位置（倒计时期间或开打后都可以；倒计时期间坦克不动） */
export function place(world, team, x, y, { heading = 0, turret = heading, speed = 0, hp } = {}) {
  const t = tank(world, team);
  t.x = x; t.y = y; t.heading = heading; t.turret = turret; t.speed = speed; t.vx = 0; t.vy = 0; t.blocked = 0;
  if (hp !== undefined) t.hp = hp;
  return t;
}
export const center = (world) => ({ x: world.w / 2, y: world.h / 2 });

// ---------------------------------------------------------------- 事件
export const ofType = (events, type) => events.filter((e) => e.type === type);
export const lastOf = (events, type) => { const l = ofType(events, type); return l[l.length - 1] ?? null; };

// ---------------------------------------------------------------- 断言辅助
/** 临时静音 console.error（引擎会把策略异常 / create 失败打到 console.error，测试里是预期行为） */
export async function quiet(fn) {
  const orig = console.error;
  console.error = () => {};
  try { return await fn(); } finally { console.error = orig; }
}
/** 临时打桩 console.log（某些 CLI 会打印） */
export async function quietLog(fn) {
  const orig = console.log;
  console.log = () => {};
  try { return await fn(); } finally { console.log = orig; }
}
export { observe };
