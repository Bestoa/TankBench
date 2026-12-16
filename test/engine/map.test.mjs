import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateMap, arenaSizeFor, EMPTY, BRICK, STEEL } from '../../src/engine/map.js';
import { Rng } from '../../src/engine/rng.js';
import { findPath } from '../../src/engine/pathfind.js';
import { CONFIG } from '../../src/engine/config.js';

const SEEDS = Array.from({ length: 40 }, (_, i) => `map-${i}`);
const TEAM_COUNTS = [2, 3, 4, 5, 6, 7, 8];
const at = (m, x, y) => m.cells[y * m.w + x];
const distToCenter = (m, s) => Math.hypot(s.x + 0.5 - m.w / 2, s.y + 0.5 - m.h / 2);

/** 检查四向镜像：每个格与它在 (w−1−x, y)、(x, h−1−y)、(w−1−x, h−1−y) 的镜像格同值 */
function mirrorViolations(m) {
  const bad = [];
  for (let y = 0; y < m.h; y++) for (let x = 0; x < m.w; x++) {
    const v = at(m, x, y);
    if (v !== at(m, m.w - 1 - x, y) || v !== at(m, x, m.h - 1 - y) || v !== at(m, m.w - 1 - x, m.h - 1 - y)) bad.push([x, y]);
  }
  return bad;
}

test('map：arenaSizeFor 队伍越多地图越大，上限 44、下限 32', () => {
  assert.equal(arenaSizeFor(2), 32);
  assert.equal(arenaSizeFor(3), 34);
  assert.equal(arenaSizeFor(4), 36);
  assert.equal(arenaSizeFor(8), 44);
  assert.equal(arenaSizeFor(12), 44, '上限 44');
  assert.equal(arenaSizeFor(1), 32, '不足 2 方按 2 方算');
  assert.equal(arenaSizeFor(0), 32);
});

test('map：尺寸、外框钢墙、内部只有三种取值', () => {
  for (const teams of TEAM_COUNTS) {
    const m = generateMap({ teams, rng: new Rng('layout') });
    assert.equal(m.w, arenaSizeFor(teams));
    assert.equal(m.h, m.w, '正方形');
    assert.equal(m.cells.length, m.w * m.h);
    for (let x = 0; x < m.w; x++) { assert.equal(at(m, x, 0), STEEL); assert.equal(at(m, x, m.h - 1), STEEL); }
    for (let y = 0; y < m.h; y++) { assert.equal(at(m, 0, y), STEEL); assert.equal(at(m, m.w - 1, y), STEEL); }
    for (let y = 1; y < m.h - 1; y++) for (let x = 1; x < m.w - 1; x++) assert.ok([EMPTY, BRICK, STEEL].includes(at(m, x, y)), `(${x},${y}) = ${at(m, x, y)}`);
  }
});

test('map：四向镜像对称（任何一方看到的地图互为镜像）', () => {
  // 曾有两处只写一侧、破坏对称：出生点 5×5 清空与连通性修复的 carve 走廊（后者给被凿的那一方多出一条直达圈心的走廊）
  for (const teams of TEAM_COUNTS) for (const seed of SEEDS) {
    const m = generateMap({ teams, rng: new Rng(seed) });
    const bad = mirrorViolations(m);
    assert.equal(bad.length, 0, `${teams} 方 ${seed}：${bad.length} 个格子与镜像不一致，例如 ${JSON.stringify(bad.slice(0, 3))}`);
  }
});

test('map：出生点数量正确、在界内、周围 5×5 全空、互不重叠', () => {
  for (const teams of TEAM_COUNTS) for (const seed of SEEDS.slice(0, 10)) {
    const m = generateMap({ teams, rng: new Rng(seed) });
    assert.equal(m.spawns.length, teams);
    for (let i = 0; i < m.spawns.length; i++) {
      const s = m.spawns[i];
      assert.ok(s.x >= 2 && s.x <= m.w - 3 && s.y >= 2 && s.y <= m.h - 3, `出生点 ${JSON.stringify(s)} 应离外框至少 2 格`);
      assert.equal(at(m, s.x, s.y), EMPTY);
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const x = s.x + dx, y = s.y + dy;
        if (x > 0 && y > 0 && x < m.w - 1 && y < m.h - 1) assert.equal(at(m, x, y), EMPTY, `出生点 (${s.x},${s.y}) 周围 (${x},${y}) 应为空`);
      }
      for (let j = 0; j < i; j++) {
        const o = m.spawns[j];
        assert.ok(Math.abs(o.x - s.x) >= 3 || Math.abs(o.y - s.y) >= 3, `出生点 ${i} 与 ${j} 靠得太近`);
      }
    }
  }
});

test('map：出生点到圈心等距、互为镜像（纯耗血局不会因位置分出胜负）', () => {
  for (const teams of TEAM_COUNTS) for (const seed of SEEDS) {
    const m = generateMap({ teams, rng: new Rng(seed) });
    const d = m.spawns.map((s) => distToCenter(m, s));
    const spread = Math.max(...d) - Math.min(...d);
    // 2/4 方的出生点在轴上，可以精确等距；8 方的对角出生点落在整数格上只能近似（17.51 vs 17.68，已是格点最优）；
    // 3/5/6/7 方等角分布在整数格上同样只能近似
    const tol = teams === 2 || teams === 4 ? 1e-9 : teams === 8 ? 0.2 : 1.0;
    assert.ok(spread <= tol, `${teams} 方 ${seed}：到圈心距离差 ${spread.toFixed(3)}`);
    // 偶数方：每个出生点都有一个镜像孪生出生点（在该镜像下整张图对称）。奇数方的等角圆环在只有 4 个元素的镜像群里
    // 不可能两两配对（3 方：一个在正上方、两个在下方两侧），标准模式只有 1v1 与 4 方，这里只约束偶数方
    if (teams % 2 === 0) for (const s of m.spawns) {
      const twin = m.spawns.some((o) => o !== s && ((o.x === s.x && o.y === m.h - 1 - s.y) || (o.y === s.y && o.x === m.w - 1 - s.x)));
      assert.ok(twin, `${teams} 方 ${seed}：出生点 ${JSON.stringify(s)} 没有镜像孪生`);
    }
  }
  // 曾有 bug：偶数尺寸下两边各自 round(c ± rad) 得到 4 与 28，并非镜像对（4 的镜像是 27），队伍 0 离圈心近 1 格
  const m2 = generateMap({ teams: 2, rng: new Rng('map-0') });
  assert.equal(m2.spawns[1].x, m2.spawns[0].x);
  assert.equal(m2.spawns[1].y, m2.h - 1 - m2.spawns[0].y);
  assert.ok(Math.abs(distToCenter(m2, m2.spawns[0]) - distToCenter(m2, m2.spawns[1])) < 1e-9);
});

test('map：每个出生点都能走到中心，中心 2×2 为空', () => {
  for (const teams of TEAM_COUNTS) for (const seed of SEEDS) {
    const m = generateMap({ teams, rng: new Rng(seed) });
    const c = { x: m.w >> 1, y: m.h >> 1 };
    for (const [dx, dy] of [[0, 0], [-1, 0], [0, -1], [-1, -1]]) assert.equal(at(m, c.x + dx, c.y + dy), EMPTY);
    for (const s of m.spawns) {
      const path = findPath(m.cells, m.w, m.h, s, c);
      assert.ok(path && path.length > 0, `${teams} 方 ${seed}：出生点 ${JSON.stringify(s)} 到中心不连通`);
    }
  }
});

test('map：同种子结果完全一致、不同种子不同', () => {
  const a = generateMap({ teams: 4, rng: new Rng('same') });
  const b = generateMap({ teams: 4, rng: new Rng('same') });
  const c = generateMap({ teams: 4, rng: new Rng('other') });
  assert.deepEqual(a.cells, b.cells);
  assert.deepEqual(a.spawns, b.spawns);
  assert.notDeepEqual(a.cells, c.cells);
  // 同一 Rng 实例被连续使用时结果随状态变化（调用方每局新建 Rng）
  const r = new Rng('seq');
  const d = generateMap({ teams: 4, rng: r });
  const e = generateMap({ teams: 4, rng: r });
  assert.notDeepEqual(d.cells, e.cells);
});

test('map：可指定尺寸；墙体密度在配置附近', () => {
  const m = generateMap({ teams: 2, rng: new Rng('size'), size: 20 });
  assert.equal(m.w, 20);
  assert.equal(m.spawns.length, 2);
  let bricks = 0, steels = 0, interior = 0;
  for (const seed of SEEDS) {
    const g = generateMap({ teams: 2, rng: new Rng(seed) });
    for (let y = 1; y < g.h - 1; y++) for (let x = 1; x < g.w - 1; x++) {
      interior++;
      if (at(g, x, y) === BRICK) bricks++; else if (at(g, x, y) === STEEL) steels++;
    }
  }
  const fb = bricks / interior, fs = steels / interior;
  const { brickDensity, steelDensity } = CONFIG.map;
  assert.ok(Math.abs(fb - brickDensity) < 0.03, `砖占比 ${fb.toFixed(3)} 应接近 ${brickDensity}（清空出生点会略降）`);
  assert.ok(fs > steelDensity && fs < steelDensity + 0.04, `钢占比 ${fs.toFixed(3)} 应接近 ${steelDensity} 之上（额外有钢墙段）`);
});
