// 网格 A* 寻路（4 邻接，砖块与钢块都视为不可通行），供策略通过 api.findPath 调用
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/** 距 (cx,cy) 最近的空格（切比雪夫距离不超过 maxR） */
export function nearestFree(cells, w, h, cx, cy, maxR = 3) {
  cx = Math.floor(cx); cy = Math.floor(cy);
  const inb = (x, y) => x >= 0 && y >= 0 && x < w && y < h;
  if (inb(cx, cy) && cells[cy * w + cx] === 0) return { x: cx, y: cy };
  for (let r = 1; r <= maxR; r++) {
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
      const x = cx + dx, y = cy + dy;
      if (inb(x, y) && cells[y * w + x] === 0) return { x, y };
    }
  }
  return null;
}

/**
 * @param {{x:number,y:number}} start 起点格
 * @param {{x:number,y:number}} goal  终点格
 * @returns {{x:number,y:number}[]|null} 不含起点的格路径；不可达返回 null
 */
export function findPath(cells, w, h, start, goal) {
  const n = w * h;
  const si = start.y * w + start.x, gi = goal.y * w + goal.x;
  if (si === gi) return [];
  const g = new Float32Array(n).fill(Infinity);
  const f = new Float32Array(n).fill(Infinity);
  const came = new Int32Array(n).fill(-1);
  const closed = new Uint8Array(n);
  const open = [si];
  const hx = goal.x, hy = goal.y;
  const hfn = (i) => Math.abs((i % w) - hx) + Math.abs(((i / w) | 0) - hy);
  g[si] = 0; f[si] = hfn(si);
  while (open.length) {
    let bi = 0;
    for (let k = 1; k < open.length; k++) if (f[open[k]] < f[open[bi]]) bi = k;
    const cur = open[bi];
    open[bi] = open[open.length - 1]; open.pop();
    if (cur === gi) {
      const path = [];
      let c = cur;
      while (c !== si) { path.push({ x: c % w, y: (c / w) | 0 }); c = came[c]; }
      return path.reverse();
    }
    if (closed[cur]) continue;
    closed[cur] = 1;
    const cx = cur % w, cy = (cur / w) | 0;
    for (const [dx, dy] of DIRS) {
      const nx = cx + dx, ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const ni = ny * w + nx;
      if (cells[ni] !== 0 || closed[ni]) continue;
      const ng = g[cur] + 1;
      if (ng < g[ni]) {
        g[ni] = ng; f[ni] = ng + hfn(ni); came[ni] = cur;
        open.push(ni);
      }
    }
  }
  return null;
}
