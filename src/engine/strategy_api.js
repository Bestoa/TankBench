// 策略 API：策略通过 api 能调用的全部能力。
// 本文件与 STRATEGY_SPEC.md 一一对应 —— 任何改动都必须同步更新规范文档。
import { CONFIG } from './config.js';
import { Rng } from './rng.js';
import { TAU, HALF_PI, norm, angDiff, clamp, dist } from './math.js';

export const SOUND_RANGE = 24;

/** 暴露给策略的只读常量 */
export const PUBLIC_CONFIG = Object.freeze({
  maxHp: CONFIG.tank.maxHp,
  maxSpeed: CONFIG.tank.maxSpeed,
  reverseSpeed: CONFIG.tank.reverseSpeed,
  accel: CONFIG.tank.accel,
  turnRate: CONFIG.tank.turnRate,
  turretRate: CONFIG.tank.turretRate,
  fireCooldown: CONFIG.tank.fireCooldown,
  damage: CONFIG.tank.damage,
  tankHalfSize: CONFIG.tank.radius,
  bulletSpeed: CONFIG.bullet.speed,
  bulletLife: CONFIG.bullet.life,
  sensorRange: CONFIG.sensor.range,
  sensorNoise: CONFIG.sensor.noise,
  soundRange: SOUND_RANGE,
  roundTimeLimit: CONFIG.round.timeLimit,
});

// 缺口跟随转向器采样的候选偏移（弧度）
const STEER_OFFSETS = [0, 0.3, -0.3, 0.6, -0.6, 0.95, -0.95, 1.35, -1.35, 1.8, -1.8, Math.PI];

/**
 * 为一辆坦克创建策略 api（每辆坦克、每个回合一份，内部记忆互相隔离）
 * @param {import('./world.js').World} world
 */
export function createStrategyApi(world, tank) {
  const rng = new Rng(`${world.seed}#${world.round}#ai${tank.team}`);
  // 参数守卫：策略传来非有限数（NaN/Infinity）时，不让它悄悄传播成"直线倒车"之类的怪行为——
  // 报告一条 error 事件（每车每 3 秒最多一条，check.mjs / run.mjs 可见），并返回安全默认值。
  const obs_time = () => world.battleTime;
  const finite = (name, args, names) => {
    for (let i = 0; i < args.length; i++) {
      const v = args[i];
      if (typeof v === 'number' && !Number.isFinite(v)) {
        world._warn(tank, `api.${name} 收到非有限数：${names[i]}=${v} —— 检查传参（undefined 变量 / 除以 0 / 角度算错）`);
        return false;
      }
    }
    return true;
  };
  // rng：区间写反或非有限数也要报，而不是返回垃圾
  const rawFloat = rng.float.bind(rng), rawInt = rng.int.bind(rng), rawPick = rng.pick.bind(rng), rawChance = rng.chance.bind(rng);
  rng.float = (a = 0, b = 1) => {
    if (!finite('rng.float', [a, b], ['a', 'b'])) return 0;
    if (a > b) { world._warn(tank, `api.rng.float(a, b) 需满足 a ≤ b，收到 a=${a}, b=${b}`); return a; }
    return rawFloat(a, b);
  };
  rng.int = (a, b) => {
    if (!finite('rng.int', [a, b], ['a', 'b'])) return 0;
    if (a > b) { world._warn(tank, `api.rng.int(a, b) 需满足 a ≤ b，收到 a=${a}, b=${b}`); return a; }
    return rawInt(a, b);
  };
  rng.pick = (arr) => (Array.isArray(arr) && arr.length ? rawPick(arr) : (world._warn(tank, `api.rng.pick(arr) 需要非空数组，收到 ${Array.isArray(arr) ? '空数组' : typeof arr}`), undefined));
  rng.chance = (p) => (Number.isFinite(p) ? rawChance(p) : (world._warn(tank, `api.rng.chance(p) 需要 0~1 的数，收到 ${p}`), false));
  // 内部记忆
  const mem = { lastSeen: null, heard: null, visits: null };
  const st = { reverseT: 0, lastA: null, reversing: false, blockedT: 0 };
  const nav = {
    goal: null, path: [], target: null, replanT: 0, elapsed: 0, timeout: 10, arrive: 0.55,
    directT: 0, freshGoal: false, last: null, stuckT: 0, reverseT: 0, reverseTurn: 1,
  };

  // ------------------------------------------------------------ 基础查询
  const wallAt = (x, y) => (finite('wallAt', [x, y], ['x', 'y']) ? world.cellAt(x, y) : 2);                 // 非有限坐标按"墙"处理
  const hasLineOfSight = (x0, y0, x1, y1) => (finite('hasLineOfSight', [x0, y0, x1, y1], ['x0', 'y0', 'x1', 'y1']) ? world.los(x0, y0, x1, y1) : false);
  const raycast = (x, y, angle, maxDist, halfWidth = 0.3) => (finite('raycast', [x, y, angle, maxDist, halfWidth], ['x', 'y', 'angle', 'maxDist', 'halfWidth']) ? world.raycast(x, y, angle, maxDist, halfWidth) : { dist: 0, hit: 'wall', type: 2 });
  const findPath = (sx, sy, tx, ty) => (finite('findPath', [sx, sy, tx, ty], ['sx', 'sy', 'tx', 'ty']) ? world.path(sx, sy, tx, ty) : null);
  /** 把落进墙里的目标点吸附到最近的空格中心（切比雪夫半径 ≤ 3）；找不到就原样返回 */
  const snapFree = (x, y) => {
    if (wallAt(x, y) === 0) return { x, y };
    const cx = Math.floor(x), cy = Math.floor(y);
    for (let r = 1; r <= 3; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
      if (wallAt(cx + dx + 0.5, cy + dy + 0.5) === 0) return { x: cx + dx + 0.5, y: cy + dy + 0.5 };
    }
    return { x, y };
  };

  /** 直线走廊（中心线 + 两侧 half 偏移）是否全通 */
  const corridorClear = (x0, y0, x1, y1, half) => {
    const dx = x1 - x0, dy = y1 - y0;
    const d = Math.hypot(dx, dy) || 1;
    const nx = (-dy / d) * half, ny = (dx / d) * half;
    return hasLineOfSight(x0, y0, x1, y1)
      && hasLineOfSight(x0 + nx, y0 + ny, x1 + nx, y1 + ny)
      && hasLineOfSight(x0 - nx, y0 - ny, x1 - nx, y1 - ny);
  };

  // ------------------------------------------------------------ 射击/躲避
  const leadAngle = (sx, sy, tx, ty, tvx, tvy) => {
    if (!finite('leadAngle', [sx, sy, tx, ty, tvx, tvy], ['sx', 'sy', 'tx', 'ty', 'tvx', 'tvy'])) return NaN;
    let px = tx, py = ty;
    for (let i = 0; i < 4; i++) {
      const t = Math.hypot(px - sx, py - sy) / CONFIG.bullet.speed;
      px = tx + tvx * t;
      py = ty + tvy * t;
    }
    return Math.atan2(py - sy, px - sx);
  };

  const threats = (self, bullets, radius = 0.85, horizon = 0.7) => {
    if (!finite('threats', [radius, horizon], ['radius', 'horizon'])) { radius = 0.85; horizon = 0.7; }
    const out = [];
    for (const b of bullets) {
      if (!b || typeof b.vx !== 'number' || !Number.isFinite(b.x) || !Number.isFinite(b.y) || !Number.isFinite(b.vx) || !Number.isFinite(b.vy)) continue;
      const rx = self.x - b.x, ry = self.y - b.y;
      const v2 = b.vx * b.vx + b.vy * b.vy;
      if (v2 < 1e-6) continue;
      const t = clamp((rx * b.vx + ry * b.vy) / v2, 0, horizon);
      const cx = b.x + b.vx * t, cy = b.y + b.vy * t;
      const miss = Math.hypot(self.x - cx, self.y - cy);
      if (miss > radius) continue;
      const dirA = Math.atan2(b.vy, b.vx);
      const cross = Math.cos(dirA) * (self.y - b.y) - Math.sin(dirA) * (self.x - b.x);
      const side = cross >= 0 ? 1 : -1;
      out.push({ bullet: b, t, miss, fleeAngle: norm(dirA + side * HALF_PI) });
    }
    out.sort((a, b) => a.t - b.t);
    return out;
  };

  // ------------------------------------------------------------ 转向
  const steerTo = (self, desired, throttle = 1, opts = {}) => {
    if (!finite('steerTo', [desired, throttle, opts.dist], ['desired', 'throttle', 'opts.dist']) || typeof desired !== 'number') return { turn: 0, throttle: 0 };   // 目标角算坏了：停车并报告
    st.reverseT = Math.max(0, st.reverseT - 1 / 60);
    // 上一帧在倒车却仍被挡住（身后也是墙）→ 倒车无效：原地转向到更空的一侧
    if (st.reversing && self.blocked > 0.5 && self.speed < -0.3 && throttle > 0) {
      st.reverseT = 0; st.reversing = false;
      const roomL = raycast(self.x, self.y, self.heading - 1.2, 1.5, 0).dist;
      const roomR = raycast(self.x, self.y, self.heading + 1.2, 1.5, 0).dist;
      return { turn: roomL > roomR ? -1 : 1, throttle: 0 };
    }
    const lookahead = opts.lookahead ?? 2.4;
    let bestA = desired, bestClear = 0;
    // 候选角"承诺"：上一帧选的方向只要还空着（> 1 格）就继续用它，不要每帧重新比较——
    // 墙边两个同样空旷的方向会因子格级的位移在打分上来回切换（实测每 6 帧翻一次，坦克原地倒车/前进交替）
    const prevClear = st.lastA !== null ? raycast(self.x, self.y, st.lastA, lookahead, 0.38).dist : 0;
    if (st.lastA !== null && prevClear > 1.0 && Math.abs(angDiff(desired, st.lastA)) < 1.3) {   // 承诺窗口 ±1.3 rad：目标方向变多了就重选
      bestA = st.lastA; bestClear = prevClear;                        // 蹙墙（blocked 高）不作废承诺：贴墙时两个对称候选会逐帧互换；真正卡死由 navigate 的倒车逻辑处理
    } else {
      let bestScore = -Infinity;
      for (const off of STEER_OFFSETS) {
        const a = desired + off;
        const clear = raycast(self.x, self.y, a, lookahead, 0.38).dist;
        let score = clear - Math.abs(off) * 0.3;
        if (score > bestScore) { bestScore = score; bestA = a; bestClear = clear; }
      }
    }
    st.lastA = bestA;
    st.blockedT = self.blocked > 0.5 && throttle > 0 ? st.blockedT + 1 / 60 : 0;
    if (st.blockedT > 0.2 && bestClear < 0.5) st.reverseT = 0.3; // 持续顶墙且前方无路：倒车
    if (st.reverseT > 0 && throttle > 0) {
      const roomL = raycast(self.x, self.y, self.heading - 1.2, 1.5, 0).dist;
      const roomR = raycast(self.x, self.y, self.heading + 1.2, 1.5, 0).dist;
      st.reversing = true;
      return { turn: roomL > roomR ? -1 : 1, throttle: -0.75 };
    }
    const diff = angDiff(self.heading, bestA);
    const absDiff = Math.abs(diff);
    let turn = clamp(diff / 0.4, -1, 1);
    let thr = throttle;
    if (world.steerLog) world.steerLog({ t: world.battleTime, team: tank.team, desired, bestA, absDiff, clear: bestClear, dist: opts.dist });
    // 不再"倒车逼近身后目标"：倒车 + 翻转转向会与前进分支逐帧切换（实测坦克原地前后抽动几十秒）。
    // 车体原地转 180° 只需 1.1 秒，直接转过去更稳；撞墙由 navigate 的卡住倒车逻辑处理。
    if (absDiff > 2.2 || (self.blocked > 0.5 && absDiff > 0.5)) thr = Math.min(thr, 0);   // 大角度 / 贴墙且需转向：原地转
    // 注意：不要把"原地转"的门槛降到 1 rad 以下——目标方向本身有抖动（路点切换、L 形对齐），门太严会追着噪声永远转下去（实测原地转向时间 ×4）
    thr = Math.min(thr, clamp((bestClear - 0.45) / 1.2, -0.6, 1));
    // 离目标越近越慢：满速 3.4 格/s 时转弯半径 ≈ 1.2 格，若目标就在 1~2 格内会永远绕着它转圈
    if (opts.dist !== undefined) thr = Math.min(thr, clamp((opts.dist - 0.3) / 2.2, 0.15, 1));
    st.reversing = thr < 0;
    return { turn, throttle: thr };
  };

  const dodge = (self, bullets, opts = {}) => {
    finite('dodge', [opts.radius, opts.horizon], ['opts.radius', 'opts.horizon']);
    const th = threats(self, bullets, opts.radius ?? 0.9, opts.horizon ?? 0.75);
    if (!th.length) { st.dodgeT = -10; return null; }
    // 躲闪侧迟滞：同一方向（±1 弧度内）的炮弹在 0.6 秒内保持上一次的躲闪侧，避免每帧左右翻转
    const b0 = th[0].bullet, dirA = Math.atan2(b0.vy, b0.vx);
    if (obs_time() - (st.dodgeT ?? -10) < 0.6 && st.dodgeSide !== undefined && Math.abs(angDiff(dirA, st.dodgeDir)) < 1.0) {
      th[0].fleeAngle = norm(dirA + st.dodgeSide * HALF_PI);
    } else {
      const cross = Math.cos(dirA) * (self.y - b0.y) - Math.sin(dirA) * (self.x - b0.x);
      st.dodgeSide = cross >= 0 ? 1 : -1; st.dodgeDir = dirA;
    }
    st.dodgeT = obs_time();
    let a = th[0].fleeAngle;
    if (raycast(self.x, self.y, a, 1.4, 0).dist < 1.1) a = norm(2 * Math.atan2(th[0].bullet.vy, th[0].bullet.vx) - a);
    return steerTo(self, a, 1);
  };

  // ------------------------------------------------------------ 导航
  const stopNavigate = () => { nav.goal = null; nav.path = []; nav.target = null; };

  /** @returns {{turn:number, throttle:number, arrived:boolean, target:object|null}} */
  const navigate = (self, x, y, opts = {}) => {
    if (!finite('navigate', [x, y, opts.arrive, opts.timeout], ['x', 'y', 'opts.arrive', 'opts.timeout'])) { stopNavigate(); return { turn: 0, throttle: 0, arrived: true, target: null }; }
    ({ x, y } = snapFree(x, y));                                     // 墙里的目标 → 最近空格，否则永远"走不到"还往墙上蹭
    nav.arrive = opts.arrive ?? 0.55;
    nav.timeout = opts.timeout ?? 10;
    if (!nav.goal || dist(nav.goal.x, nav.goal.y, x, y) > 0.6 || opts.reset) {
      nav.goal = { x, y };
      nav.path = []; nav.replanT = 0; nav.elapsed = 0; nav.directT = 0; nav.freshGoal = true;
    }
    const g = nav.goal;
    nav.elapsed += 1 / 60;
    const dGoal = dist(self.x, self.y, g.x, g.y);
    if (nav.elapsed > nav.timeout || dGoal < nav.arrive) {
      const timedOut = nav.elapsed > nav.timeout && dGoal >= nav.arrive;
      const target = timedOut ? { x: g.x, y: g.y } : null;   // 超时：把没走到的目标带回去，让调用方能拉黑它
      stopNavigate();
      return { turn: 0, throttle: 0, arrived: true, timedOut, target };
    }
    const direct = corridorClear(self.x, self.y, g.x, g.y, 0.38);
    nav.directT = direct ? nav.directT + 1 / 60 : 0;
    if (direct && (nav.directT > 0.35 || nav.freshGoal)) {
      nav.path = [];
      nav.target = g;
    } else {
      nav.replanT -= 1 / 60;
      if (nav.replanT <= 0 || nav.path.length === 0) {
        const oldFirst = nav.path[0];
        nav.path = findPath(self.x, self.y, g.x, g.y) || [];
        // 路径承诺：新路的第一个路点和旧的不同、但旧路点仍在路上了（等代价的另一条路），继续走旧的——否则会左右横跳
        if (oldFirst && nav.path.length > 1 && (nav.path[0].x !== oldFirst.x || nav.path[0].y !== oldFirst.y)) {
          const i = nav.path.findIndex((p) => p.x === oldFirst.x && p.y === oldFirst.y);
          if (i > 0 && corridorClear(self.x, self.y, oldFirst.x, oldFirst.y, 0.36)) nav.path.unshift(nav.path.splice(i, 1)[0]);
        }
        nav.replanT = 1.0 + rng.float(0, 0.5);
        if (!nav.path.length && dGoal > 1.5) {                       // 无路可走且不能直线到达：别对着墙磨到超时
          const target = { x: g.x, y: g.y };
          stopNavigate();
          return { turn: 0, throttle: 0, arrived: true, timedOut: true, unreachable: true, target };
        }
      }
      while (nav.path.length > 1 && corridorClear(self.x, self.y, nav.path[0].x, nav.path[0].y, 0.36) && corridorClear(self.x, self.y, nav.path[1].x, nav.path[1].y, 0.36)) nav.path.shift();
      while (nav.path.length > 1 && dist(self.x, self.y, nav.path[0].x, nav.path[0].y) < 0.45 && corridorClear(self.x, self.y, nav.path[1].x, nav.path[1].y, 0.36)) nav.path.shift();   // 拐角不切内角：去下一个路点的走廊通了才切
      nav.target = nav.path[0] || g;
    }
    nav.freshGoal = false;

    // 对角路点：若不能直线穿过走廊，就先沿一个轴对齐（L 形走位），避免斜着擦墙角
    let aimX = nav.target.x, aimY = nav.target.y;
    if (!direct && Math.abs(aimX - self.x) > 0.3 && Math.abs(aimY - self.y) > 0.3) {
      const okH = corridorClear(self.x, self.y, aimX, self.y, 0.38);
      const okV = corridorClear(self.x, self.y, self.x, aimY, 0.38);
      if (okH && !okV) aimY = self.y;
      else if (okV && !okH) aimX = self.x;
      else if (okH && okV) {
        // 先走哪个轴：对同一个路点只决定一次（按位移大的轴），否则车一动比较结果就翻转，目标方向在 90° 间来回跳
        if (!nav.axisT || nav.axisT.x !== nav.target.x || nav.axisT.y !== nav.target.y) {
          nav.axisT = { x: nav.target.x, y: nav.target.y };
          nav.axis = Math.abs(aimX - self.x) >= Math.abs(aimY - self.y) ? 'H' : 'V';
        }
        if (nav.axis === 'H') aimY = self.y; else aimX = self.x;
      }
    }
    const moved = nav.last ? dist(self.x, self.y, nav.last.x, nav.last.y) : 1;
    nav.last = { x: self.x, y: self.y };
    if (nav.reverseT > 0 && self.blocked > 0.5 && self.speed < -0.3) nav.reverseT = 0; // 倒车也被挡：放弃
    if (nav.reverseT > 0) {
      nav.reverseT -= 1 / 60;
      st.reversing = true;
      return { turn: nav.reverseTurn, throttle: -1, arrived: false, target: nav.target };
    }
    if (self.blocked > 0.6 || (moved < 0.004 && self.speed > 0.8)) nav.stuckT += (self.blocked > 0.6 ? 2 : 1) / 60;   // 贴墙（不论速度）或原地不动
    else nav.stuckT = Math.max(0, nav.stuckT - 2 / 60);
    if (nav.stuckT > 1.0) {
      nav.stuckT = 0; nav.reverseT = 0.7; nav.replanT = 0;
      const roomL = raycast(self.x, self.y, self.heading - 1.2, 1.5, 0).dist, roomR = raycast(self.x, self.y, self.heading + 1.2, 1.5, 0).dist;
      nav.reverseTurn = roomL > roomR ? -1 : 1;                      // 倒车时朝空的一侧转（随机选边会原地打转）
    }
    const cmd = steerTo(self, Math.atan2(aimY - self.y, aimX - self.x), 1, { dist: dist(self.x, self.y, aimX, aimY) });
    return { ...cmd, arrived: false, target: nav.target };
  };

  // ------------------------------------------------------------ 锁圈
  /** 当前圈的"安全半径"：圈外掉血；下一步（nextR）之后的半径也要留出 margin，否则刚到就出圈 */
  const zoneSafeR = (margin = 2) => {
    const z = world.zone;
    if (!z || !z.active) return Infinity;
    return Math.max(0, (z.nextT !== null ? z.nextR : z.r) - margin);
  };
  const inZone = (x, y, margin = 2) => { const z = world.zone; if (!z || !z.active) return true; return dist(x, y, z.x, z.y) <= zoneSafeR(margin); };

  /**
   * 锁圈规避：圈外 → 立即回圈（最优先）；圈内但靠边、下一步会出圈（lead 秒内）或正在收缩 → 提前往圈内挪。
   * 返回 navigate 风格的移动指令（label '进圈' / '靠圈内'），安全时返回 null。每帧与 navigate/roam 只能调用一个。
   */
  const zoneAvoid = (self, obs, opts = {}) => {
    const z = world.zone;
    if (!z || !z.active) return null;
    const margin = opts.margin ?? 3, lead = opts.lead ?? 8;        // 提前 8 秒开始挪（锁圈 10 秒收一步，车速 3.4 格/s 足够绕墙）
    const d = dist(self.x, self.y, z.x, z.y);
    const urgent = self.inZone === false;
    const soon = z.nextT !== null && z.nextT - world.battleTime <= lead;
    if (!urgent && !soon && !z.ramping) return null;
    const targetR = zoneSafeR(margin);
    if (!urgent && d <= targetR) return null;
    if (d < 0.3) return null;                                           // 就在圈心
    // 目标点要稳定：按"当前安全半径"缓存，直到到达或锁圈再收一步——否则目标随自己移动逐帧漂移，navigate 不停重规划，坦克在圈边来回蹭
    const ux = d > 1e-6 ? (self.x - z.x) / d : 1, uy = d > 1e-6 ? (self.y - z.y) / d : 0;
    const safeR = Math.max(0, Math.min(d, targetR - 0.5));
    if (!st.zoneT || st.zoneT.safeR !== targetR) {                      // 只在锁圈再收一步（安全半径变了）时换目标
      st.zoneT = { x: z.x + ux * safeR, y: z.y + uy * safeR, safeR: targetR };
      st.zoneAlt = null;
    }
    let r = navigate(self, st.zoneT.x, st.zoneT.y, { arrive: 0.5, timeout: 6 });
    if (!urgent && d <= targetR + 1.0 && (r.arrived || !z.ramping)) { st.zoneT = null; return null; }   // 已经够靠内（距安全边界 1 格以内）：别贴着目标点来回蹭，该干嘛干嘛
    // 目标点可能落在被砖墙围死的小口袋里（寻路视为不可达）——每帧都返回 arrived/throttle 0，坦克会站在圈外等死。
    // 此时在圈内采样几个方向，找最近的可达点（每 0.5 秒最多 3 次寻路）；实在找不到就朝圈心硬走
    if (r.unreachable || r.timedOut || st.zoneAlt) {
      if (st.zoneAlt && world.battleTime >= st.zoneAltT) st.zoneAlt = null;
      if (!st.zoneAlt && world.battleTime >= (st.zoneTryT || 0)) {
        st.zoneTryT = world.battleTime + 0.5;
        const baseA = Math.atan2(self.y - z.y, self.x - z.x);
        let tries = 0;
        outer: for (const rr of [targetR, targetR * 0.7, Math.max(1.5, targetR * 0.4), 0]) {
          for (let i = 0; i < 12 && tries < 3; i++) {
            const a = baseA + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * (Math.PI / 6);   // 从自己这侧开始向两侧展开
            const cx = z.x + Math.cos(a) * rr, cy = z.y + Math.sin(a) * rr;
            if (wallAt(cx, cy) !== 0) continue;
            tries++;
            if (findPath(self.x, self.y, cx, cy)) { st.zoneAlt = { x: cx, y: cy }; st.zoneAltT = world.battleTime + 1.5; break outer; }
          }
        }
      }
      if (st.zoneAlt) r = navigate(self, st.zoneAlt.x, st.zoneAlt.y, { arrive: 0.6, timeout: 6, reset: true });
      else if (r.unreachable || r.timedOut) { r = steerTo(self, Math.atan2(z.y - self.y, z.x - self.x), 1); r.arrived = false; r.target = { x: z.x, y: z.y }; }
    }
    r.label = urgent ? '进圈' : '靠圈内';
    return r;
  };

  // ------------------------------------------------------------ 搜索/选点
  const pickRoamPoint = (self, opts = {}) => {
    const minD = opts.minD ?? 5, maxD = opts.maxD ?? 16, now = obs_time();
    const { w, h } = world;
    const CS = 4, cw = Math.ceil(w / CS), ch = Math.ceil(h / CS);
    if (!mem.visits || mem.visits.length !== cw * ch) mem.visits = new Uint8Array(cw * ch);
    const cx = Math.floor(self.x / CS), cy = Math.floor(self.y / CS);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const x = cx + dx, y = cy + dy;
      if (x >= 0 && y >= 0 && x < cw && y < ch && mem.visits[y * cw + x] < 255) mem.visits[y * cw + x]++;
    }
    const bad = mem.badRoam || (mem.badRoam = []);           // 最近导航超时的点：20 秒内不再选它们附近
    const cands = [];
    for (let i = 0; i < 36; i++) {
      const x = rng.int(1, w - 2) + 0.5, y = rng.int(1, h - 2) + 0.5;
      if (wallAt(x, y) !== 0) continue;
      const d = dist(self.x, self.y, x, y);
      if (d < minD || d > maxD) continue;
      if (bad.some((b) => Math.abs(b.x - x) < 1.5 && Math.abs(b.y - y) < 1.5 && now - b.t < 20)) continue;
      if (!inZone(x, y, 4)) continue;                                   // 不去即将出圈的地方（留 4 格余量，别贴着圈边巡逻）
      cands.push({ x, y, score: mem.visits[Math.floor(y / CS) * cw + Math.floor(x / CS)] * 4 + rng.float(0, 3) });
    }
    cands.sort((a, b) => a.score - b.score);
    for (const c of cands.slice(0, 3)) if (findPath(self.x, self.y, c.x, c.y)) return c;   // 优先可达（最多 3 次寻路）
    return cands[0] ?? { x: w / 2, y: h / 2 };
  };

  const coverFrom = (self, fromX, fromY, maxR = 6) => {
    const cx = Math.floor(self.x), cy = Math.floor(self.y);
    let best = null, bestD = 1e9;
    for (let dy = -maxR; dy <= maxR; dy++) for (let dx = -maxR; dx <= maxR; dx++) {
      const x = cx + dx, y = cy + dy;
      if (x < 1 || y < 1 || x >= world.w - 1 || y >= world.h - 1) continue;
      if (wallAt(x, y) !== 0) continue;
      const wx = x + 0.5, wy = y + 0.5;
      if (hasLineOfSight(wx, wy, fromX, fromY)) continue;
      if (!inZone(wx, wy, 2)) continue;                                 // 掩体要在圈内
      const d = dist(self.x, self.y, wx, wy);
      if (d < bestD) { bestD = d; best = { x: wx, y: wy }; }
    }
    return best;
  };

  const defensiveSpot = (self, maxR = 7, exclude = null) => {
    const cx = Math.floor(self.x), cy = Math.floor(self.y);
    const { w, h } = world;
    const cands = [];
    for (let dy = -maxR; dy <= maxR; dy++) for (let dx = -maxR; dx <= maxR; dx++) {
      const x = cx + dx, y = cy + dy;
      if (x < 1 || y < 1 || x >= w - 1 || y >= h - 1) continue;
      if (wallAt(x, y) !== 0) continue;
      if (exclude && exclude.has(`${x},${y}`)) continue;
      if (!inZone(x + 0.5, y + 0.5, 3.5)) continue;                     // 阵地要在下一步圈里靠内（靠边死角会被锁圈吃掉）
      let free4 = 0, free8 = 0;
      for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
        if (!ox && !oy) continue;
        if (wallAt(x + ox, y + oy) === 0) { free8++; if (!ox || !oy) free4++; }
      }
      if (free4 === 0) continue;
      const d = dist(self.x, self.y, x + 0.5, y + 0.5);
      // 锁圈启用时：离圈心越近越好（最后只剩 minR 格，圈心附近才是全程安全的死角），否则每收一步都得搬家、离开掩体
      const z = world.zone;
      const dc = z && z.active ? dist(x + 0.5, y + 0.5, z.x, z.y) : 0;
      const zoneScore = z && z.active ? clamp((z.minR + 4 - dc) * 0.5, -3, 3) : 0;
      cands.push({ x: x + 0.5, y: y + 0.5, d, score: (4 - free4) * 2 + (8 - free8) * 0.6 - d * 0.12 + zoneScore + rng.float(0, 0.3) });
    }
    cands.sort((a, b) => b.score - a.score);
    for (let i = 0; i < Math.min(6, cands.length); i++) {
      const c = cands[i];
      if (c.d < 0.6) return c;
      if (findPath(self.x, self.y, c.x, c.y)) return c;
    }
    return cands[0] || null;
  };

  const evadePoint = (self, awayAngle, distance = 6) => {
    for (let i = 0; i < 24; i++) {
      const a = awayAngle + rng.float(-0.7, 0.7);
      const d = distance * rng.float(0.7, 1.2);
      const x = clamp(self.x + Math.cos(a) * d, 1.5, world.w - 1.5), y = clamp(self.y + Math.sin(a) * d, 1.5, world.h - 1.5);
      if (wallAt(x, y) === 0) return { x, y };
    }
    return { x: self.x, y: self.y };
  };

  // ------------------------------------------------------------ 综合巡逻
  const roam = (self, obs, opts = {}) => {
    const memory = opts.memory ?? 8;
    // 自动记录最近目击
    let seen = null;
    for (const e of obs.enemies) if (!seen || e.dist < seen.dist) seen = e;
    if (seen) mem.lastSeen = { x: seen.x, y: seen.y, t: obs.time };

    let goalPos = null, mode = null, breakAim = null;
    const zoneMove = zoneAvoid(self, obs);
    if (zoneMove && self.inZone === false) return zoneMove;             // 圈外：立刻回圈，优先于追击/循声
    if (mem.lastSeen && obs.time - mem.lastSeen.t < memory && inZone(mem.lastSeen.x, mem.lastSeen.y, 1)) { goalPos = mem.lastSeen; mode = 'chase'; }
    else if (opts.listen !== false && obs.sounds && obs.sounds.length) {
      let s = null;
      for (const c of obs.sounds) if (!s || c.t > s.t) s = c;
      if (s && obs.time - s.t < 5) {
        const fresh = !mem.heard || Math.abs(mem.heard.srcT - s.t) > 0.3;
        // 循声迟滞：当前声源至少追 heardHold 秒再换，除非新枪声近得多（< 4 格或不到一半距离）——
        // 多方混战里枪声此起彼伏，每来一声就改目标会让坦克原地打转（实测 demo-attack 转向每 3 帧翻一次）
        const hold = opts.heardHold ?? 1.5;
        const switchable = fresh && (!mem.heard || obs.time - mem.heard.t >= hold || s.dist < 4 || s.dist < mem.heard.dist * 0.6);
        if (switchable) {
          const hp = snapFree(self.x + Math.cos(s.angle) * s.dist, self.y + Math.sin(s.angle) * s.dist);
          mem.heard = { x: hp.x, y: hp.y, t: obs.time, srcT: s.t, dist: s.dist, reachable: !!findPath(self.x, self.y, hp.x, hp.y) };   // 声源常在墙里：吸附到空格，并确认走得到
        }
        goalPos = mem.heard.reachable ? mem.heard : null; mode = goalPos ? 'heard' : null;
        if (!goalPos && mode === null) mem.heard = null;
      }
    }
    if (goalPos) {
      if (mode === 'chase' && opts.breakWalls && self.cooldown <= 0) {
        const a = Math.atan2(goalPos.y - self.y, goalPos.x - self.x);
        const r = raycast(self.x, self.y, a, 3.2, 0.38);
        if (r.hit === 'wall' && r.type === 1) breakAim = a;
      }
    }
    let r;
    if (goalPos) r = navigate(self, goalPos.x, goalPos.y, { timeout: opts.timeout ?? 10 });
    else if (nav.goal && !inZone(nav.goal.x, nav.goal.y, 1.5)) { stopNavigate(); r = { turn: 0, throttle: 0, arrived: true, target: null }; }   // 旧目标快出圈了：放弃，换点
    else if (nav.goal) r = navigate(self, nav.goal.x, nav.goal.y, { timeout: opts.timeout ?? 10 });
    else r = { turn: 0, throttle: 0, arrived: true, target: null };

    if (zoneMove) { if (opts.throttle !== undefined) zoneMove.throttle *= opts.throttle; return zoneMove; }   // 圈内靠边且快收缩：先挪进去，再搜索
    if (r.arrived) {
      if (r.timedOut && mode === null && r.target) (mem.badRoam || (mem.badRoam = [])).push({ x: r.target.x, y: r.target.y, t: obs_time() });   // 走不到的漫游点：20 秒内不再选
      if (mode === 'chase') mem.lastSeen = null;
      if (mode === 'heard') mem.heard = null;
      const p = pickRoamPoint(self, { minD: opts.minD ?? 5, maxD: opts.maxD ?? 16 });
      // 漫游点是"去看看这一片"，不是精确坐标：到达 0.9 格内即算到达，避免贴近目标时绕圈
      r = navigate(self, p.x, p.y, { timeout: opts.timeout ?? 10, arrive: opts.arrive ?? 0.9 });
      r.target = p;
      mode = null;
    }
    if (opts.throttle !== undefined) r.throttle *= opts.throttle;
    if (breakAim !== null) { r.aim = breakAim; r.fire = true; r.label = '破墙'; }
    else r.label = mode === 'chase' ? '追击' : mode === 'heard' ? '循声搜索' : '搜索';
    return r;
  };

  const api = {
    team: tank.team,
    id: tank.id,
    arena: { w: world.w, h: world.h },
    config: PUBLIC_CONFIG,
    rng,
    log: (msg) => world._emit({ type: 'log', team: tank.team, message: String(msg).slice(0, 80) }),
    // 查询
    wallAt, hasLineOfSight, raycast, findPath,
    // 数学
    // 两种写法都行：angleTo(self, x, y) 或 angleTo(self, point)（point 为任何带 x/y 的对象，如敌人、目标点）
    angleTo: (self, x, y) => {
      if (x !== null && typeof x === 'object') return finite('angleTo', [x.x, x.y], ['target.x', 'target.y']) ? Math.atan2(x.y - self.y, x.x - self.x) : NaN;
      return finite('angleTo', [x, y], ['x', 'y']) ? Math.atan2(y - self.y, x - self.x) : NaN;
    },
    angleDiff: (from, to) => (finite('angleDiff', [from, to], ['from', 'to']) ? angDiff(from, to) : 0),
    // 射击/躲避/锁圈
    leadAngle, threats, dodge, zoneAvoid,
    /** (x, y) 是否在锁圈安全半径内（默认留 2 格余量，按下一步收缩后的半径算）；锁圈未启用时恒为 true */
    inZone: (x, y, margin = 2) => (finite('inZone', [x, y, margin], ['x', 'y', 'margin']) ? inZone(x, y, margin) : false),
    // 转向/导航
    steerTo, navigate, stopNavigate,
    // 选点
    pickRoamPoint, coverFrom, defensiveSpot, evadePoint,
    // 综合
    roam,
  };
  return Object.freeze(api);
}
