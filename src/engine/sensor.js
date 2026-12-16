// 传感器：把"世界真值"转成某个坦克能观察到的信息（有限视野、视线遮挡、位置噪声）
import { CONFIG, STEP } from './config.js';
import { dist, angDiff } from './math.js';

/**
 * @param {import('./world.js').World} world
 * @param {object} tank
 */
export function observe(world, tank) {
  const S = CONFIG.sensor;
  const enemies = [], allies = [], bullets = [];

  for (const o of world.tanks) {
    if (o === tank || !o.alive) continue;
    const d = dist(tank.x, tank.y, o.x, o.y);
    if (d > S.range) continue;
    const bearing = Math.atan2(o.y - tank.y, o.x - tank.x);
    const info = {
      id: o.id, team: o.team,
      x: o.x, y: o.y, vx: o.vx, vy: o.vy,
      heading: o.heading, turret: o.turret, hp: o.hp,
      dist: d, angle: bearing, relAngle: angDiff(tank.heading, bearing),
    };
    if (o.team === tank.team) { allies.push(info); continue; }
    // 敌人必须视线无遮挡才可见，并附加位置噪声
    if (!world.los(tank.x, tank.y, o.x, o.y)) continue;
    info.x += tank.noise.float(-S.noise, S.noise);
    info.y += tank.noise.float(-S.noise, S.noise);
    enemies.push(info);
  }

  // 来袭炮弹靠"听觉"感知：不需要视线，但限制在感知半径内
  for (const b of world.bullets) {
    if (b.team === tank.team) continue;
    const d = dist(tank.x, tank.y, b.x, b.y);
    if (d > S.range) continue;
    bullets.push({ x: b.x, y: b.y, vx: b.vx, vy: b.vy, team: b.team, dist: d, angle: Math.atan2(b.vy, b.vx) });
  }

  // 枪声：24 格内其他队伍的开火，只给方向和距离（用于残局搜索）
  const sounds = [];
  for (const s of world.sounds) {
    if (s.team === tank.team) continue;
    const d = dist(tank.x, tank.y, s.x, s.y);
    if (d > 24) continue;
    sounds.push({ angle: Math.atan2(s.y - tank.y, s.x - tank.x), dist: d, t: s.t });
  }

  const self = {
    id: tank.id, team: tank.team,
    x: tank.x, y: tank.y, heading: tank.heading, turret: tank.turret,
    speed: tank.speed, vx: tank.vx, vy: tank.vy,
    blocked: tank.blocked, // 上一帧被墙阻挡的程度 0~1（>0.5 基本就是顶着墙）
    inZone: tank.inZone !== false, // 是否在锁圈内（圈外每秒掉 zone.dps 血）
    hp: tank.hp, maxHp: CONFIG.tank.maxHp, cooldown: tank.cooldown,
  };

  const aliveTeams = new Set();
  for (const o of world.tanks) if (o.alive) aliveTeams.add(o.team);

  return {
    time: world.battleTime, dt: STEP,
    self,
    arena: { w: world.w, h: world.h },
    aliveTeams: aliveTeams.size, // 仍存活的阵营数（含自己），可用于"残局"判断
    walls: world.cells,             // 只读！行主序 Uint8Array，索引 y*w+x；0 空 1 砖 2 钢
    wallAt: tank.api.wallAt,        // (x, y) → 0/1/2（接受浮点坐标）
    zone: world.zone ? { x: world.zone.x, y: world.zone.y, r: Math.round(world.zone.r * 100) / 100, ramping: world.zone.ramping, nextT: world.zone.nextT, nextR: Math.round(world.zone.nextR * 100) / 100,
      hold: world.zone.hold, stepEvery: world.zone.stepEvery, steps: world.zone.steps, minR: world.zone.minR, dps: world.zone.dps, active: world.zone.active } : null,
    enemies, allies, bullets, sounds,
    lastHit: tank.lastHit ? { ...tank.lastHit } : null,
  };
}
