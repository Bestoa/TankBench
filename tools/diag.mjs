// 逐秒诊断：观察坦克位置、速度、可见敌人、开火/命中与意图标签，用于调参
// 用法：node tools/diag.mjs <teams> <策略文件路径或 strategies/ 下的文件名/id，逗号分隔，默认 example> [seed] [seconds]
//       WATCH=队伍编号 环境节量可每 10 帧盯梢一辆坦克并打印周围 13×13 局部地图
import { Match } from '../src/engine/match.js';
import { loadStrategySpec } from './lib/strategies.mjs';

const teams = Number(process.argv[2]) || 2;
const specs = (process.argv[3] || 'example').split(',');
const seed = process.argv[4] || 'diag';
const seconds = Number(process.argv[5]) || 40;
const STEP = 1 / 60;

const registry = new Map();
const ids = [];
for (const spec of specs) {
  try {
    const s = await loadStrategySpec(spec);
    registry.set(s.id, s); ids.push(s.id);
  } catch (e) { console.log(e.message); process.exit(2); }
}
while (ids.length < teams) ids.push(registry.keys().next().value);

const match = new Match(() => ({ teams, strategyIds: ids, rounds: 1, seed }), registry);
match.onEvent = (ev) => {
  if (ev.type === 'error') console.log(`  [策略异常] ${ev.strategy}: ${ev.message}`);
  if (ev.type === 'kill') console.log(`  ** 击杀! ${ev.killerName}(${ev.killerStrategy}) → ${ev.victimName}(${ev.victimStrategy}) @ ${ev.t.toFixed(1)}s`);
  if (ev.type === 'roundEnd') console.log(`  ** 回合结束: ${ev.winner === null ? '平局' : '队伍' + ev.winner} (${ev.reason})`);
};
match.start();
const world = match.world;
console.log(`地图 ${world.w}x${world.h}  seed=${world.mapSeed}  阵容: ${ids.join(', ')}`);
{
  const rows = [];
  for (let y = 0; y < world.h; y++) {
    let s = '';
    for (let x = 0; x < world.w; x++) {
      const c = world.cells[y * world.w + x];
      const sp = world.tanks.find((t) => Math.floor(t.x) === x && Math.floor(t.y) === y && !world.battleTime);
      s += sp ? String(sp.team) : c === 2 ? '#' : c === 1 ? 'x' : '.';
    }
    rows.push(s);
  }
  console.log(rows.join('\n'));
}

const watch = process.env.WATCH !== undefined ? Number(process.env.WATCH) : null;
const fmt = (v) => (typeof v === 'number' ? v.toFixed(2) : String(v));
let nextLog = 0;
let steps = 0;
const maxSteps = seconds * 60;
while (steps < maxSteps && world.state !== 'over') {
  match.step(STEP);
  steps++;
  if (watch !== null && steps % 10 === 0 && world.battleTime > 0) {
    const t = world.tanks[watch];
    const c = t.cmd || {};
    console.log(`  [watch${watch}] pos=(${fmt(t.x)},${fmt(t.y)}) h=${fmt(t.heading)} turret=${fmt(t.turret)} v=${fmt(t.speed)} blk=${fmt(t.blocked)} ` +
      `cmd(t=${fmt(c.turn)}, th=${fmt(c.throttle)}, fire=${c.fire ? 1 : 0}) en=${t.obs?.enemies?.length ?? 0} s/h=${t.shots}/${t.hits} hp=${fmt(t.hp)} lbl=${c.debug?.label}`);
    if (steps % 300 === 0) {
      const cx = Math.floor(t.x), cy = Math.floor(t.y);
      const rows = [];
      for (let y = cy - 6; y <= cy + 6; y++) {
        let s = '   ';
        for (let x = cx - 6; x <= cx + 6; x++) {
          if (x < 0 || y < 0 || x >= world.w || y >= world.h) { s += '#'; continue; }
          s += x === cx && y === cy ? 'T' : world.cells[y * world.w + x] === 2 ? '#' : world.cells[y * world.w + x] === 1 ? 'x' : '.';
        }
        rows.push(s);
      }
      console.log(rows.join('\n'));
    }
  }
  if (world.battleTime >= nextLog && watch === null) {
    nextLog += 2;
    const line = world.tanks.map((t) => {
      const dbg = t.cmd?.debug?.label ?? '-';
      const en = t.obs?.enemies?.length ?? 0;
      return `${t.name}(${t.strategy.id}) @(${t.x.toFixed(1)},${t.y.toFixed(1)}) v=${t.speed.toFixed(1)} hp=${t.hp.toFixed(0)} en=${en} s/h=${t.shots}/${t.hits} [${dbg}]`;
    }).join('\n   ');
    console.log(`t=${world.battleTime.toFixed(0)}s\n   ${line}`);
  }
}
console.log(`结束: state=${world.state} winner=${world.winner} reason=${world.reason} t=${world.battleTime.toFixed(1)}`);
