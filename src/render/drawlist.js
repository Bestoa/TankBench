// 绘制列表：把世界状态转换成实例数组（每个实例 12 个 float：rgba, x, y, w, h, rot, shape, 0, 0）
import { CONFIG } from '../engine/config.js';
import { BRICK, STEEL } from '../engine/map.js';
import { mixColor, clamp } from '../engine/math.js';

export const SHAPE = { RECT: 0, CIRCLE: 1, RING: 2, DIAMOND: 3, TRIANGLE: 4, RECT_OUTLINE: 5, GLOW: 6 };
export const STRIDE = 12;

export class DrawList {
  constructor(max = 16000) {
    this.max = max;
    this.data = new Float32Array(max * STRIDE);
    this.count = 0;
  }
  reset() { this.count = 0; }
  push(x, y, w, h, rot, shape, c) {
    if (this.count >= this.max) return;
    const o = this.count * STRIDE, d = this.data;
    d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = c[3] ?? 1;
    d[o + 4] = x; d[o + 5] = y; d[o + 6] = w; d[o + 7] = h;
    d[o + 8] = rot; d[o + 9] = shape; d[o + 10] = 0; d[o + 11] = 0;
    this.count++;
  }
  rect(x, y, w, h, c, rot = 0) { this.push(x, y, w, h, rot, SHAPE.RECT, c); }
  circle(x, y, d, c) { this.push(x, y, d, d, 0, SHAPE.CIRCLE, c); }
  ring(x, y, d, c) { this.push(x, y, d, d, 0, SHAPE.RING, c); }
  diamond(x, y, w, h, c, rot = 0) { this.push(x, y, w, h, rot, SHAPE.DIAMOND, c); }
  glow(x, y, d, c) { this.push(x, y, d, d, 0, SHAPE.GLOW, c); }
  /** 从 (x0,y0) 到 (x1,y1) 的线段（用旋转矩形实现） */
  line(x0, y0, x1, y1, width, c) {
    const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy);
    if (len < 1e-4) return;
    this.rect((x0 + x1) / 2, (y0 + y1) / 2, len, width, c, Math.atan2(dy, dx));
  }
}

const C = {
  brick: [0.74, 0.36, 0.22, 1], brickDark: [0.52, 0.25, 0.15, 1], mortar: [0.32, 0.15, 0.1, 1],
  steel: [0.6, 0.65, 0.74, 1], steelDark: [0.4, 0.45, 0.55, 1], steelLight: [0.86, 0.9, 0.98, 1],
  tread: [0.4, 0.42, 0.48, 1], treadLight: [0.58, 0.6, 0.66, 1], barrel: [0.07, 0.07, 0.09, 1],
  wreck: [0.17, 0.17, 0.19, 1], wreckDark: [0.09, 0.09, 0.1, 1],
  white: [1, 1, 1, 1],
};
const T = CONFIG.tank;

/**
 * 把世界画进绘制列表
 * @param {DrawList} dl
 * @param {import('../engine/world.js').World} world
 * @param {{intent?:boolean, particles?:boolean, time:number}} opts
 */
export function paintWorld(dl, world, opts) {
  const { w, h, cells, brickHp } = world;
  const time = opts.time || 0;

  // 1. 队伍辉光（地面标识）
  for (const t of world.tanks) {
    if (!t.alive) continue;
    dl.glow(t.x, t.y, 2.2, [t.color[0], t.color[1], t.color[2], 0.22]);
  }

  // 2. 残骸
  for (const t of world.tanks) {
    if (t.alive) continue;
    dl.circle(t.x, t.y, 1.3, [0, 0, 0, 0.45]);
    const px = Math.cos(t.heading + Math.PI / 2), py = Math.sin(t.heading + Math.PI / 2);
    dl.rect(t.x + px * 0.3, t.y + py * 0.3, 0.86, 0.2, C.wreckDark, t.heading);
    dl.rect(t.x - px * 0.3, t.y - py * 0.3, 0.86, 0.2, C.wreckDark, t.heading);
    dl.rect(t.x, t.y, 0.7, 0.62, C.wreck, t.heading);
    dl.circle(t.x, t.y, 0.44, [0.24, 0.22, 0.22, 1]);
    dl.rect(t.x + Math.cos(t.turret) * 0.3, t.y + Math.sin(t.turret) * 0.3, 0.5, 0.12, [0.12, 0.12, 0.13, 1], t.turret);
  }

  // 3. 墙体
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = cells[y * w + x];
      if (!c) continue;
      const cx = x + 0.5, cy = y + 0.5;
      if (c === BRICK) {
        const damaged = brickHp[y * w + x] < CONFIG.map.brickHp;
        dl.rect(cx, cy, 0.98, 0.98, damaged ? C.brickDark : C.brick);
        dl.rect(cx, cy, 0.98, 0.07, C.mortar);
        dl.rect(cx - 0.25, cy - 0.26, 0.07, 0.45, C.mortar);
        dl.rect(cx + 0.25, cy + 0.26, 0.07, 0.45, C.mortar);
        if (damaged) dl.diamond(cx, cy, 0.5, 0.5, [0.15, 0.07, 0.05, 0.7], 0.6);
      } else if (c === STEEL) {
        // 钢板：底色 + 深色描边 + 四颗铆钉 + 左上高光
        dl.rect(cx, cy, 0.98, 0.98, C.steel);
        dl.push(cx, cy, 0.86, 0.86, 0, SHAPE.RECT_OUTLINE, C.steelDark);
        dl.rect(cx - 0.3, cy - 0.3, 0.26, 0.06, C.steelLight, -0.78);
        for (const [rx, ry] of [[-0.3, -0.3], [0.3, -0.3], [-0.3, 0.3], [0.3, 0.3]]) dl.circle(cx + rx, cy + ry, 0.13, C.steelDark);
      }
    }
  }

  // 4. 炮弹
  for (const b of world.bullets) {
    const col = b.color;
    dl.glow(b.x, b.y, 1.1, [col[0], col[1], col[2], 0.55]);
    dl.line(b.x - b.vx * 0.035, b.y - b.vy * 0.035, b.x, b.y, 0.12, [col[0], col[1], col[2], 0.5]);
    dl.circle(b.x, b.y, 0.26, [1, 0.98, 0.9, 1]);
  }

  // 5. 坦克
  for (const t of world.tanks) if (t.alive) paintTank(dl, t, time);

  // 6. 血条
  for (const t of world.tanks) {
    if (!t.alive) continue;
    const f = clamp(t.hp / T.maxHp, 0, 1);
    dl.rect(t.x, t.y - 0.78, 0.96, 0.15, [0, 0, 0, 0.65]);
    const col = f > 0.5 ? [0.3, 0.85, 0.45, 1] : f > 0.25 ? [1, 0.8, 0.3, 1] : [1, 0.35, 0.3, 1];
    dl.rect(t.x - 0.46 + 0.46 * f, t.y - 0.78, 0.92 * f, 0.1, col);
  }

  // 7. 粒子
  if (opts.particles !== false) paintParticles(dl, world);

  // 8. 调试/意图覆盖层
  if (opts.intent) paintIntent(dl, world, time);
}

function paintTank(dl, t, time) {
  const col = t.color;
  const light = [...mixColor(col, [1, 1, 1], 0.4), 1];
  const dark = [...mixColor(col, [0, 0, 0], 0.45), 1];
  const base = [col[0], col[1], col[2], 1];
  const h = t.heading, tu = t.turret;
  const px = Math.cos(h + Math.PI / 2), py = Math.sin(h + Math.PI / 2);
  // 地面阴影
  dl.circle(t.x + 0.06, t.y + 0.08, 1.05, [0, 0, 0, 0.35]);
  // 履带：钢灰色，紧贴车体两侧（只比车体长一点，不再外叉）
  const TO = 0.34;                                   // 履带中心线到车体中轴的距离
  dl.rect(t.x + px * TO, t.y + py * TO, 0.9, 0.22, C.tread, h);
  dl.rect(t.x - px * TO, t.y - py * TO, 0.9, 0.22, C.tread, h);
  dl.rect(t.x + px * (TO + 0.04), t.y + py * (TO + 0.04), 0.8, 0.07, C.treadLight, h);   // 履带面上的浅色纹
  dl.rect(t.x - px * (TO + 0.04), t.y - py * (TO + 0.04), 0.8, 0.07, C.treadLight, h);
  // 车体
  dl.rect(t.x, t.y, 0.78, 0.66, dark, h);
  dl.rect(t.x, t.y, 0.64, 0.52, base, h);
  dl.rect(t.x + Math.cos(h) * 0.3, t.y + Math.sin(h) * 0.3, 0.1, 0.46, light, h);
  // 炮管 + 炮口制退器
  const bx = Math.cos(tu), by = Math.sin(tu);
  dl.rect(t.x + bx * 0.4, t.y + by * 0.4, 0.64, 0.15, C.barrel, tu);
  dl.rect(t.x + bx * 0.7, t.y + by * 0.7, 0.1, 0.24, [0.26, 0.26, 0.3, 1], tu);
  // 炮塔
  dl.circle(t.x, t.y, 0.62, dark);
  dl.circle(t.x, t.y, 0.5, light);
  dl.circle(t.x, t.y, 0.34, base);
  // 命中闪白
  if (t.flash > 0) dl.rect(t.x, t.y, 0.82, 0.7, [1, 1, 1, Math.min(1, t.flash * 6)], h);
  // 开火后坐力微光
  if (t.cooldown > T.fireCooldown - 0.08) dl.glow(t.x + bx * 0.8, t.y + by * 0.8, 1.0, [1, 0.9, 0.6, 0.8]);
}

function paintParticles(dl, world) {
  for (const p of world.particles) {
    const k = Math.max(0, p.life / p.maxLife);
    const c = p.color;
    switch (p.kind) {
      case 'glow': dl.glow(p.x, p.y, p.size * 2, [c[0], c[1], c[2], k * 0.9]); break;
      case 'smoke': dl.glow(p.x, p.y, p.size * 2.2, [c[0], c[1], c[2], k * 0.45]); break;
      case 'rect': dl.rect(p.x, p.y, p.size, p.size * 0.6, [c[0], c[1], c[2], k], p.rot); break;
      default: dl.circle(p.x, p.y, p.size * 2, [c[0], c[1], c[2], k]);
    }
  }
}

function paintIntent(dl, world, time) {
  const R = CONFIG.sensor.range;
  for (const t of world.tanks) {
    if (!t.alive) continue;
    const col = t.color;
    const c = (a) => [col[0], col[1], col[2], a];
    // 感知范围（淡）
    dl.ring(t.x, t.y, R * 2, c(0.06));
    // 炮塔指向线
    const bx = Math.cos(t.turret), by = Math.sin(t.turret);
    dl.line(t.x + bx * 0.6, t.y + by * 0.6, t.x + bx * 6, t.y + by * 6, 0.05, c(0.25));
    // 车体朝向箭头（不依赖 debug 数据：策略没输出 cmd.debug 时也要画）
    const hx = Math.cos(t.heading), hy = Math.sin(t.heading);
    dl.push(t.x + hx * 1.0, t.y + hy * 1.0, 0.5, 0.3, t.heading, SHAPE.TRIANGLE, c(0.8));
    const dbg = t.cmd && t.cmd.debug;
    if (!dbg) continue;
    // 目标：菱形 + 旋转环
    if (dbg.target) {
      dl.diamond(dbg.target.x, dbg.target.y, 0.7, 0.7, c(0.95), time * 2);
      dl.ring(dbg.target.x, dbg.target.y, 1.1, c(0.5));
    }
    // 移动目标：队伍色小环 + 淡连线
    if (dbg.moveTo && Number.isFinite(dbg.moveTo.x)) {
      dl.line(t.x, t.y, dbg.moveTo.x, dbg.moveTo.y, 0.035, [1, 1, 1, 0.08]);
      dl.ring(dbg.moveTo.x, dbg.moveTo.y, 0.5, c(0.7));
      dl.circle(dbg.moveTo.x, dbg.moveTo.y, 0.16, c(0.9));
    }
  }
  // 阵亡标记
  for (const t of world.tanks) {
    if (t.alive) continue;
    const s = 0.5;
    dl.line(t.x - s, t.y - s, t.x + s, t.y + s, 0.14, [1, 0.3, 0.3, 0.6]);
    dl.line(t.x - s, t.y + s, t.x + s, t.y - s, 0.14, [1, 0.3, 0.3, 0.6]);
  }
}
