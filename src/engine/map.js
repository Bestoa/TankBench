// 随机地图生成：四向镜像对称（保证各方公平）+ 出生点连通性修复
import { CONFIG } from './config.js';
import { TAU, HALF_PI, clamp } from './math.js';

export const EMPTY = 0, BRICK = 1, STEEL = 2;

/** 队伍越多地图越大：2 方 32×32，每多一方 +2，上限 44 */
export function arenaSizeFor(teams) {
  return Math.min(44, 32 + (Math.max(2, teams) - 2) * 2);
}

/**
 * @returns {{ w:number, h:number, cells:Uint8Array, spawns:{x:number,y:number}[] }}
 */
export function generateMap({ teams, rng, size }) {
  const w = size ?? arenaSizeFor(teams), h = w;
  const cells = new Uint8Array(w * h);
  const idx = (x, y) => y * w + x;
  const put = (x, y, v) => { cells[idx(x, y)] = v; };
  const mirror = (x, y, v) => { // 四向镜像
    put(x, y, v); put(w - 1 - x, y, v); put(x, h - 1 - y, v); put(w - 1 - x, h - 1 - y, v);
  };

  // 1. 外框钢墙
  for (let x = 0; x < w; x++) { put(x, 0, STEEL); put(x, h - 1, STEEL); }
  for (let y = 0; y < h; y++) { put(0, y, STEEL); put(w - 1, y, STEEL); }

  // 2. 在左上象限随机撒砖块/钢块，再镜像到四个象限
  const qw = w >> 1, qh = h >> 1;
  const { brickDensity, steelDensity } = CONFIG.map;
  for (let y = 1; y < qh; y++) {
    for (let x = 1; x < qw; x++) {
      const r = rng.next();
      let v = EMPTY;
      if (r < steelDensity) v = STEEL;
      else if (r < steelDensity + brickDensity) v = BRICK;
      if (v) mirror(x, y, v);
    }
  }

  // 3. 几段短钢墙作为“设计感”的掩体
  for (let i = 0; i < CONFIG.map.steelLines; i++) {
    let x = rng.int(3, qw - 2), y = rng.int(3, qh - 2);
    const horiz = rng.chance(0.5), len = rng.int(2, 4);
    for (let k = 0; k < len; k++) {
      const cx = clamp(x + (horiz ? k : 0), 1, qw - 1), cy = clamp(y + (horiz ? 0 : k), 1, qh - 1);
      mirror(cx, cy, STEEL);
    }
  }

  // 4. 出生点：等角分布在内切圆环上；任意两方到圈心的距离相等（2/4/8 方时与镜像对称一致，见下）
  const spawns = [];
  const cx = (w - 1) / 2, cy = (h - 1) / 2, rad = w / 2 - 4;
  // 负方向的坐标取成正方向的镜像格（远端 = size−1−近端）。偶数尺寸的镜像轴在两格之间（(w−1)/2 = 15.5），
  // 两边各自 round(c ± rad) 会得到 4 与 28 这种相差 1 格、并非镜像对的点（4 的镜像是 27）——
  // 到圈心 (w/2, h/2) 的距离不等，纯耗血时一方必先死（实测 1v1 双方不动时队伍 0 必胜）。
  const coord = (c, size, k) => { const a = Math.abs(k) < 1e-9 ? 0 : Math.abs(k); const near = Math.round(c - a * rad); return k > 1e-9 ? (size - 1) - near : near; };   // |k|≈0 即在轴上（先把 cos/sin 的 1e-16 误差归零，否则 round(21.5 − 2e-15) 会掉成 21）
  for (let i = 0; i < teams; i++) {
    const a = -HALF_PI + (i * TAU) / teams;
    spawns.push({
      x: clamp(coord(cx, w, Math.cos(a)), 2, w - 3),
      y: clamp(coord(cy, h, Math.sin(a)), 2, h - 3),
    });
  }
  // 极端情况下出生点重合/过近时做微调
  for (let i = 0; i < spawns.length; i++) {
    for (let j = 0; j < i; j++) {
      const a = spawns[i], b = spawns[j];
      if (Math.abs(a.x - b.x) < 3 && Math.abs(a.y - b.y) < 3) a.x = clamp(a.x + 3, 2, w - 3);
    }
  }

  // 5. 清空出生点周围 5×5——连同三处镜像格一起清。只清出生点那一侧会在轴外开出一片不对称的空地
  //    （偶数尺寸的镜像轴在两格之间，出生点所在的格没有格点与之重合），四向对称就被破坏了
  for (const s of spawns) {
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) clearMirrored(cells, w, h, s.x + dx, s.y + dy);
  }

  // 6. 连通性：任何出生点若与中心不连通，就凿一条 L 形走廊到中心
  ensureConnectivity(cells, w, h, spawns, rng);

  return { w, h, cells, spawns };
}

function flood(cells, w, h, start) {
  const seen = new Uint8Array(w * h);
  const q = [start.y * w + start.x];
  seen[q[0]] = 1;
  while (q.length) {
    const i = q.pop();
    const x = i % w, y = (i / w) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const ni = ny * w + nx;
      if (seen[ni] || cells[ni] !== EMPTY) continue;
      seen[ni] = 1;
      q.push(ni);
    }
  }
  return seen;
}

/** 清空一个格及其三处镜像格（只动内部格，不碰外框） */
function clearMirrored(cells, w, h, x, y) {
  for (const [mx, my] of [[x, y], [w - 1 - x, y], [x, h - 1 - y], [w - 1 - x, h - 1 - y]]) {
    if (mx > 0 && my > 0 && mx < w - 1 && my < h - 1) cells[my * w + mx] = EMPTY;
  }
}

/** 从 a 到 b 凿一条 L 形走廊（随机先横后纵或先纵后横），每一格连同镜像格一起清——否则只有被凿的那一方多出一条直达圈心的走廊 */
function carve(cells, w, h, a, b, rng) {
  let x = a.x, y = a.y;
  const stepX = () => { while (x !== b.x) { x += Math.sign(b.x - x); clearMirrored(cells, w, h, x, y); } };
  const stepY = () => { while (y !== b.y) { y += Math.sign(b.y - y); clearMirrored(cells, w, h, x, y); } };
  if (rng.chance(0.5)) { stepX(); stepY(); } else { stepY(); stepX(); }
}

function ensureConnectivity(cells, w, h, spawns, rng) {
  // 先把中心 2×2 打开，作为汇聚点
  const c = { x: w >> 1, y: h >> 1 };
  for (const [dx, dy] of [[0, 0], [-1, 0], [0, -1], [-1, -1]]) {
    const x = c.x + dx, y = c.y + dy;
    if (x > 0 && y > 0 && x < w - 1 && y < h - 1) cells[y * w + x] = EMPTY;
  }
  let seen = flood(cells, w, h, c);
  for (const s of spawns) {
    if (seen[s.y * w + s.x]) continue;
    carve(cells, w, h, s, c, rng);
    seen = flood(cells, w, h, c);
  }
}
