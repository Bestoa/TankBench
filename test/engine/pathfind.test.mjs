import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nearestFree, findPath } from '../../src/engine/pathfind.js';
import { EMPTY, BRICK, STEEL } from '../../src/engine/map.js';

/** 构造网格：walls = [[x, y, 值], …] */
function grid(w, h, walls = []) {
  const cells = new Uint8Array(w * h);
  for (const [x, y, v] of walls) cells[y * w + x] = v;
  return cells;
}
const isAdjacent = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) === 1;

test('pathfind：nearestFree 空格返回自身、墙里返回最近的空格', () => {
  const w = 10, h = 10;
  const cells = grid(w, h, [[5, 5, STEEL], [4, 4, BRICK]]);
  assert.deepEqual(nearestFree(cells, w, h, 2, 3), { x: 2, y: 3 });
  assert.deepEqual(nearestFree(cells, w, h, 2.7, 3.2), { x: 2, y: 3 }, '浮点坐标向下取整');
  // (5,5) 是钢墙；半径 1 的环里第一个空格是 (4,4)？不——(4,4) 是砖，按扫描顺序取到的第一个空格
  const n = nearestFree(cells, w, h, 5, 5);
  assert.equal(cells[n.y * w + n.x], EMPTY);
  assert.ok(Math.max(Math.abs(n.x - 5), Math.abs(n.y - 5)) <= 3);
});

test('pathfind：nearestFree 按切比雪夫半径由近及远搜索，maxR 内找不到返回 null', () => {
  const w = 7, h = 7;
  // 把 (3,3) 及其周围一圈（半径 1）全堵上，只留半径 2 的格
  const walls = [[3, 3, STEEL]];
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (dx || dy) walls.push([3 + dx, 3 + dy, BRICK]);
  const cells = grid(w, h, walls);
  assert.deepEqual(nearestFree(cells, w, h, 3, 3), { x: 1, y: 1 }, '半径 2 的环从 (dy=-2, dx=-2) 开始扫，先遇到 (1,1)');
  assert.equal(nearestFree(cells, w, h, 3, 3, 1), null, '半径 1 内没有空格');
  // 越界起点：在界内找
  const m = nearestFree(cells, w, h, -5, -5, 10);
  assert.deepEqual(m, { x: 0, y: 0 });
});

test('pathfind：findPath 在空地上给出最短 4 邻接路径（不含起点、含终点）', () => {
  const w = 10, h = 10;
  const cells = grid(w, h);
  const path = findPath(cells, w, h, { x: 0, y: 0 }, { x: 3, y: 2 });
  assert.equal(path.length, 5);
  assert.deepEqual(path[path.length - 1], { x: 3, y: 2 });
  assert.notDeepEqual(path[0], { x: 0, y: 0 }, '不含起点');
  let cur = { x: 0, y: 0 };
  for (const p of path) { assert.ok(isAdjacent(cur, p), `相邻步 ${JSON.stringify(cur)}→${JSON.stringify(p)}`); cur = p; }
  assert.equal(new Set(path.map((p) => `${p.x},${p.y}`)).size, path.length, '不重复经过同一格');
  // 起点即终点
  assert.deepEqual(findPath(cells, w, h, { x: 4, y: 4 }, { x: 4, y: 4 }), []);
  // 同种子/同输入结果一致（A* 的展开顺序是确定的）
  assert.deepEqual(findPath(cells, w, h, { x: 0, y: 0 }, { x: 3, y: 2 }), path);
});

test('pathfind：findPath 绕墙、砖与钢都不可通行、不可达返回 null', () => {
  const w = 10, h = 10;
  // x=1 一列从 y=0 到 y=8 是钢，只留 y=9 的口子
  const walls = Array.from({ length: 9 }, (_, y) => [1, y, STEEL]);
  const cells = grid(w, h, walls);
  const path = findPath(cells, w, h, { x: 0, y: 0 }, { x: 2, y: 0 });
  assert.equal(path.length, 20, '绕到 y=9 的口子再回来：9 + 2 + 9');
  let cur = { x: 0, y: 0 };
  for (const p of path) { assert.ok(isAdjacent(cur, p)); assert.equal(cells[p.y * w + p.x], EMPTY, '路径不穿墙'); cur = p; }
  assert.deepEqual(cur, { x: 2, y: 0 });
  // 终点被砖围死 → 不可达
  const brickCells = grid(w, h, [[5, 4, BRICK], [4, 5, BRICK], [6, 5, BRICK], [5, 6, BRICK]]);
  assert.equal(findPath(brickCells, w, h, { x: 0, y: 0 }, { x: 5, y: 5 }), null);
  // 砖墙同样算不可通行（不能"打穿"）
  assert.equal(findPath(grid(w, h, [[1, 0, BRICK], [1, 1, BRICK]]), w, h, { x: 0, y: 0 }, { x: 2, y: 0 }).length, 6, '绕过 2 格砖：下、下、右、右、上、上');
  // 起点被完全围死
  assert.equal(findPath(grid(w, h, [[1, 5, STEEL], [3, 5, STEEL], [2, 4, STEEL], [2, 6, STEEL]]), w, h, { x: 2, y: 5 }, { x: 8, y: 8 }), null);
});
