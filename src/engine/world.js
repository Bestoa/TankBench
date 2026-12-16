// 模拟世界：坦克、炮弹、墙体、粒子、回合状态。纯逻辑，不依赖 DOM / 渲染。
import { CONFIG } from './config.js';
import { Rng } from './rng.js';
import { createStrategyApi } from './strategy_api.js';
import { norm, clamp, rotateToward, TAU } from './math.js';
import { generateMap, EMPTY, BRICK, STEEL } from './map.js';
import { findPath, nearestFree } from './pathfind.js';
import { observe } from './sensor.js';

const T = CONFIG.tank, B = CONFIG.bullet;
const CMD_IDLE = Object.freeze({ throttle: 0, turn: 0, aim: null, fire: false, debug: null });

export class World {
  /**
   * @param {{teams:number, strategyObjs:object[], seed:string, round:number, variant?:number, onEvent?:(ev:object)=>void}} opts
   */
  constructor({ teams, strategyObjs, seed, round, variant = 0, onEvent }) {
    this.onEvent = onEvent || (() => {});
    this.round = round;
    this.variant = variant;
    this.seed = seed;
    this.mapSeed = `${seed}#${round}${variant ? `v${variant}` : ''}`;
    this.map = generateMap({ teams, rng: new Rng(this.mapSeed) });
    const { w, h, cells, spawns } = this.map;
    this.w = w; this.h = h; this.cells = cells;
    this.brickHp = new Uint8Array(w * h);
    for (let i = 0; i < cells.length; i++) if (cells[i] === BRICK) this.brickHp[i] = CONFIG.map.brickHp;

    this.teamCount = teams;
    this.teams = [];       // { team, name, color, strategy:{id,name}, tank }
    this.tanks = [];
    this.bullets = [];
    this.particles = [];
    this.sounds = [];      // 枪声事件 {x, y, t, team}，供"听觉"感知
    this.fx = new Rng(`${this.mapSeed}#fx`);
    this.time = 0;         // 含倒计时
    this.battleTime = 0;   // 开打后的时间
    this.state = 'countdown';
    this.countdown = CONFIG.round.countdown;
    this.winner = null;
    this.reason = null;
    this.nextTankId = 1;
    this.nextBulletId = 1;
    this.zoneEnabled = CONFIG.zone.enabled;
    this.zone = this._zoneAt(0);

    for (let i = 0; i < teams; i++) this._spawnTeam(i, strategyObjs[i], spawns[i], seed, round);
  }

  // ---------------------------------------------------------------- 出生
  _spawnTeam(team, strat, spawn, seed, round) {
    const name = CONFIG.teams[team], color = CONFIG.colors[team];
    const cx = (this.w - 1) / 2, cy = (this.h - 1) / 2;
    const heading = Math.atan2(cy - (spawn.y + 0.5), cx - (spawn.x + 0.5));
    const tank = {
      id: this.nextTankId++, team, name, color,
      x: spawn.x + 0.5, y: spawn.y + 0.5,
      heading, turret: heading, speed: 0, vx: 0, vy: 0, blocked: 0,
      hp: T.maxHp, alive: true, cooldown: 0, flash: 0,
      kills: 0, deaths: 0, shots: 0, hits: 0, lastHit: null,
      cmd: null, obs: null, errors: 0, lastErrorT: -10,
      wreckAge: 0, smokeT: 0,
      noise: new Rng(`${seed}#${round}#noise${team}`),
    };
    tank.api = createStrategyApi(this, tank);
    tank.strategy = strat;
    tank.brain = this._safeCreate(tank, strat);
    this.tanks.push(tank);
    this.teams.push({ team, name, color, strategy: { id: strat.id, name: strat.name }, tank });
  }

  /** 调用策略的 create()；失败则返回 null（坦克将静止）并把错误送进战报 */
  _safeCreate(tank, strat) {
    try {
      const brain = strat.create(tank.api, strat.params);   // params：策略自己声明的可调参数（可能被训练工具覆盖）
      if (!brain || typeof brain.decide !== 'function') throw new Error('create(api) 必须返回带 decide(obs) 方法的对象');
      return brain;
    } catch (e) {
      tank.errors = 1e9;
      const message = (e && e.message) || String(e);
      this.onEvent({ type: 'error', team: tank.team, strategy: strat.id, message, stack: (e && e.stack) || '', t: this.battleTime });
      console.error(`[策略 ${strat.id}] create() 失败:`, e);
      return null;
    }
  }

  /** 运行中切换某队的策略（重新创建 api 与大脑，保留坦克状态） */
  setStrategy(team, strat) {
    const t = this.tanks.find((o) => o.team === team);
    if (!t) return;
    t.api = createStrategyApi(this, t);
    t.strategy = strat;
    t.errors = 0;
    t.brain = this._safeCreate(t, strat);
    const info = this.teams[team];
    if (info) info.strategy = { id: strat.id, name: strat.name };
  }

  // ---------------------------------------------------------------- 查询工具
  cellAt(x, y) {
    const xi = Math.floor(x), yi = Math.floor(y);
    if (xi < 0 || yi < 0 || xi >= this.w || yi >= this.h) return STEEL;
    return this.cells[yi * this.w + xi];
  }

  los(x0, y0, x1, y1) {
    const d = Math.hypot(x1 - x0, y1 - y0);
    const n = Math.max(1, Math.ceil(d / 0.2));
    for (let i = 1; i < n; i++) {
      const t = i / n;
      if (this.cellAt(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t) !== EMPTY) return false;
    }
    return true;
  }

  /** 单条细射线 */
  _ray(x, y, dx, dy, maxDist) {
    const step = 0.08;
    for (let d = step; d < maxDist; d += step) {
      const c = this.cellAt(x + dx * d, y + dy * d);
      if (c !== EMPTY) return { dist: d, type: c };
    }
    return { dist: maxDist, type: 0 };
  }

  /**
   * 厚射线：从中心及左右各 halfWidth 处发射三条平行射线，取最近命中。
   * 这样策略探测的就是"整辆车"能否通过，而不只是一个点。起点在墙内的射线忽略。
   */
  raycast(x, y, angle, maxDist, halfWidth = 0.3) {
    const dx = Math.cos(angle), dy = Math.sin(angle);
    const px = -dy, py = dx;
    let best = maxDist, type = 0;
    for (const off of halfWidth > 0 ? [-halfWidth, 0, halfWidth] : [0]) {
      const sx = x + px * off, sy = y + py * off;
      if (this.cellAt(sx, sy) !== EMPTY) continue;
      const r = this._ray(sx, sy, dx, dy, maxDist);
      if (r.dist < best) { best = r.dist; type = r.type; }
    }
    return { dist: best, hit: best < maxDist ? 'wall' : 'none', type };
  }

  /** 世界坐标 → 世界坐标的路点列表（格中心，末尾为精确目标点）；不可达返回 null */
  path(sx, sy, tx, ty) {
    const s = nearestFree(this.cells, this.w, this.h, Math.floor(sx), Math.floor(sy));
    const g = nearestFree(this.cells, this.w, this.h, Math.floor(tx), Math.floor(ty));
    if (!s || !g) return null;
    const cellsPath = findPath(this.cells, this.w, this.h, s, g);
    if (!cellsPath) return null;
    const out = cellsPath.map((c) => ({ x: c.x + 0.5, y: c.y + 0.5 }));
    if (out.length && g.x === Math.floor(tx) && g.y === Math.floor(ty)) out[out.length - 1] = { x: tx, y: ty };
    return out;
  }

  _emit(ev) { ev.t = this.battleTime; this.onEvent(ev); }

  // ---------------------------------------------------------------- 主步进
  step(dt) {
    this.time += dt;
    this._updateParticles(dt);
    if (this.state === 'countdown') {
      this.countdown -= dt;
      if (this.countdown <= 1e-9) { this.state = 'running'; this._emit({ type: 'battleStart' }); }   // 1e-9：避免 1.6 − 96/60 的浮点残差让倒计时多跑一步
      return;
    }
    this._updateWrecks(dt);
    if (this.state !== 'running') return;
    this.battleTime += dt;
    this.zone = this._zoneAt(this.battleTime);
    for (const t of this.tanks) t.inZone = true;
    if (this.zoneEnabled) this._applyZone(dt);
    if (this.sounds.length && this.battleTime - this.sounds[0].t > 2.5) this.sounds = this.sounds.filter((s) => this.battleTime - s.t <= 2.5);

    for (const t of this.tanks) if (t.alive) this._think(t, dt);
    for (const t of this.tanks) if (t.alive) this._move(t, dt);
    this._separateTanks();
    this._updateBullets(dt);
    this._checkEnd();
  }

  // ---------------------------------------------------------------- 锁圈
  /**
   * t 时刻的圈：圆心 = 场地中心。hold 秒内保持全场外接圆 r0；之后每 stepEvery 秒收一步、每步在 ramp 秒内平滑收完，
   * 共 steps 步收到 minR。nextT = 下一步开始时刻（最后一步之后为 null），nextR = 那一步收完后的半径，ramping = 正在收。
   */
  _zoneAt(t) {
    const Z = CONFIG.zone, r0 = Math.hypot(this.w, this.h) / 2, step = (r0 - Z.minR) / Z.steps;
    const k = Math.max(-1, Math.floor((t - Z.hold) / Z.stepEvery));  // 已开始的步数（-1 表示第一步还没开始）
    const u = k < 0 ? 0 : clamp(((t - Z.hold) - k * Z.stepEvery) / Z.ramp, 0, 1);
    const done = k < 0 ? 0 : Math.min(k, Z.steps) + (k < Z.steps ? u : 0);
    const r = Math.max(Z.minR, r0 - step * done);
    const ramping = k >= 0 && k < Z.steps && u < 1;
    // nextT/nextR：正在收的这一步（ramping 时）或下一步的开始时刻与收完后的半径；收完所有步后 nextT = null
    const stepIdx = ramping ? k : k + 1;
    const nextT = stepIdx < Z.steps ? Z.hold + stepIdx * Z.stepEvery : null;
    return { x: this.w / 2, y: this.h / 2, r, r0, step, hold: Z.hold, stepEvery: Z.stepEvery, ramp: Z.ramp, steps: Z.steps, minR: Z.minR, dps: Z.dps,
      nextT, nextR: nextT !== null ? Math.max(Z.minR, r0 - step * (stepIdx + 1)) : Z.minR, ramping, active: this.zoneEnabled };
  }

  /** 圈外的坦克持续掉血；掉到 0 视为被锁圈淘汰（不记功于任何队伍） */
  _applyZone(dt) {
    const z = this.zone;
    for (const t of this.tanks) {
      if (!t.alive || Math.hypot(t.x - z.x, t.y - z.y) <= z.r) continue;
      t.hp -= z.dps * dt;
      t.inZone = false;
      if (t.hp <= 0) this._killTank(t, null);
    }
  }

  // ---------------------------------------------------------------- 决策
  /**
   * 策略侧的"软错误"：cmd 或 api 参数含非有限数等。引擎按安全值继续跑，但把它作为 error 事件送进战报
   * （每车每 3 秒最多一条），这样 check.mjs / run.mjs 会立刻看到，而不是被 NaN→0 静默吞掉。
   */
  _warn(tank, message) {
    if (this.time - (tank.lastWarnT ?? -10) <= 3) return;
    tank.lastWarnT = this.time;
    this._emit({ type: 'error', team: tank.team, strategy: tank.strategy.id, message, stack: '' });
  }

  _think(t, dt) {
    const obs = observe(this, t);
    t.obs = obs;
    let cmd = CMD_IDLE;
    if (t.brain && t.errors <= 60) {
      try {
        cmd = t.brain.decide(obs) || CMD_IDLE;
      } catch (e) {
        t.errors++;
        if (this.time - t.lastErrorT > 3) {
          t.lastErrorT = this.time;
          this._emit({ type: 'error', team: t.team, strategy: t.strategy.id, message: (e && e.message) || String(e), stack: (e && e.stack) || '' });
          console.error(`[策略 ${t.strategy.id} / ${t.name}] 异常:`, e);
        }
        cmd = CMD_IDLE;
      }
    }
    const aim = typeof cmd.aim === 'number' && Number.isFinite(cmd.aim) ? cmd.aim : null;
    const num = (v) => { const n = +v; return Number.isFinite(n) ? n : 0; };   // 非有限数（含 ±Infinity）一律按 0，而不是被 clamp 成 ±1
    t.cmd = {
      throttle: clamp(num(cmd.throttle), -1, 1),
      turn: clamp(num(cmd.turn), -1, 1),
      aim,
      fire: !!cmd.fire,
      debug: cmd.debug || null,
    };
    // 非有限数不被静默吞掉：报告出来（引擎已按 0 处理）。缺省字段（undefined）是合法的。
    const bad = [];
    if (cmd.throttle !== undefined && !Number.isFinite(+cmd.throttle)) bad.push(`throttle=${String(cmd.throttle)}`);
    if (cmd.turn !== undefined && !Number.isFinite(+cmd.turn)) bad.push(`turn=${String(cmd.turn)}`);
    if (cmd.aim != null && !(typeof cmd.aim === 'number' && Number.isFinite(cmd.aim))) bad.push(`aim=${String(cmd.aim)}`);
    if (cmd.debug && typeof cmd.debug === 'object') {
      for (const k of ['moveTo', 'target']) { const p = cmd.debug[k]; if (p != null && !(Number.isFinite(p.x) && Number.isFinite(p.y))) bad.push(`debug.${k}`); }
    }
    if (bad.length) this._warn(t, `cmd 含非有限数：${bad.join(', ')} —— 引擎按 0 处理，但这是 bug（常见：undefined 变量、除以 0、角度算错）`);
  }

  // ---------------------------------------------------------------- 运动
  _move(t, dt) {
    const c = t.cmd || CMD_IDLE;
    t.heading = norm(t.heading + c.turn * T.turnRate * dt);
    const target = c.throttle >= 0 ? c.throttle * T.maxSpeed : c.throttle * T.reverseSpeed;
    const dv = target - t.speed;
    t.speed += clamp(dv, -T.accel * dt, T.accel * dt);
    const ox = t.x, oy = t.y;
    this._moveAxis(t, 'x', Math.cos(t.heading) * t.speed * dt);
    this._moveAxis(t, 'y', Math.sin(t.heading) * t.speed * dt);
    const intended = Math.abs(t.speed) * dt;
    const actual = Math.hypot(t.x - ox, t.y - oy);
    // 被阻挡程度：0 = 完全按预期移动，1 = 一点没动
    t.blocked = intended > 1e-5 ? clamp(1 - actual / intended, 0, 1) : 0;
    t.vx = Math.cos(t.heading) * t.speed;
    t.vy = Math.sin(t.heading) * t.speed;
    if (c.aim !== null) t.turret = rotateToward(t.turret, c.aim, T.turretRate * dt);
    t.cooldown = Math.max(0, t.cooldown - dt);
    t.flash = Math.max(0, t.flash - dt);
    if (c.fire && t.cooldown <= 0) this._fire(t);
  }

  _moveAxis(t, axis, amount) {
    if (amount === 0) return;
    const r = T.radius, eps = 1e-6;
    const pre = axis === 'x' ? t.x : t.y;
    if (axis === 'x') t.x += amount; else t.y += amount;
    const x0 = Math.floor(t.x - r), x1 = Math.floor(t.x + r - eps);
    const y0 = Math.floor(t.y - r), y1 = Math.floor(t.y + r - eps);
    for (let cy = Math.max(0, y0); cy <= Math.min(this.h - 1, y1); cy++) {
      for (let cx = Math.max(0, x0); cx <= Math.min(this.w - 1, x1); cx++) {
        if (this.cells[cy * this.w + cx] === EMPTY) continue;
        if (axis === 'x') {
          if (pre + r > cx && pre - r < cx + 1) continue; // 移动前就已重叠（属于另一轴的问题），不在本轴处理
          t.x = amount > 0 ? cx - r - 1e-4 : cx + 1 + r + 1e-4;
        } else {
          if (pre + r > cy && pre - r < cy + 1) continue;
          t.y = amount > 0 ? cy - r - 1e-4 : cy + 1 + r + 1e-4;
        }
      }
    }
  }

  _separateTanks() {
    const ts = this.tanks, min = T.radius * 2;
    for (let i = 0; i < ts.length; i++) for (let j = i + 1; j < ts.length; j++) {
      const a = ts[i], b = ts[j];
      if (!a.alive || !b.alive) continue;
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.hypot(dx, dy);
      if (d >= min || d < 1e-6) continue;
      const push = (min - d) / 2, nx = dx / d, ny = dy / d;
      a.x -= nx * push; a.y -= ny * push; b.x += nx * push; b.y += ny * push;
      this._resolveWalls(a); this._resolveWalls(b);
    }
  }

  _resolveWalls(t) {
    const r = T.radius, eps = 1e-6;
    for (let iter = 0; iter < 2; iter++) {
      const x0 = Math.floor(t.x - r), x1 = Math.floor(t.x + r - eps);
      const y0 = Math.floor(t.y - r), y1 = Math.floor(t.y + r - eps);
      let any = false;
      for (let cy = Math.max(0, y0); cy <= Math.min(this.h - 1, y1); cy++) {
        for (let cx = Math.max(0, x0); cx <= Math.min(this.w - 1, x1); cx++) {
          if (this.cells[cy * this.w + cx] === EMPTY) continue;
          const penR = t.x + r - cx, penL = cx + 1 - (t.x - r);
          const penD = t.y + r - cy, penU = cy + 1 - (t.y - r);
          if (Math.min(penR, penL) < Math.min(penD, penU)) t.x += penR < penL ? -penR - 1e-4 : penL + 1e-4;
          else t.y += penD < penU ? -penD - 1e-4 : penU + 1e-4;
          any = true;
        }
      }
      if (!any) break;
    }
  }

  // ---------------------------------------------------------------- 开火/炮弹
  _fire(t) {
    t.cooldown = T.fireCooldown;
    const a = t.turret, dx = Math.cos(a), dy = Math.sin(a);
    const mx = t.x + dx * 0.72, my = t.y + dy * 0.72;
    // 炮口在墙里（贴墙开火）照样发射：炮弹下一步就撞上这堵墙——砖墙会被贴脸打碎，钢墙只冒火花。
    // 原规则是"直接不发射"，守在死角里的坦克会对着墙白按一辈子开火（实测防守 Demo 整局 0 发）
    const b = { id: this.nextBulletId++, x: mx, y: my, vx: dx * B.speed, vy: dy * B.speed, team: t.team, owner: t.id, color: t.color, life: B.life };
    this.bullets.push(b);
    t.shots++;
    this.sounds.push({ x: mx, y: my, t: this.battleTime, team: t.team });
    this._emit({ type: 'fire', team: t.team, owner: t.id, bid: b.id, x: mx, y: my, angle: a });
    this._muzzle(mx, my, a);
  }

  _updateBullets(dt) {
    let anyDead = false;
    for (const b of this.bullets) {
      b.x += b.vx * dt; b.y += b.vy * dt; b.life -= dt;
      const cx = Math.floor(b.x), cy = Math.floor(b.y);
      if (cx < 0 || cy < 0 || cx >= this.w || cy >= this.h) { b.dead = true; anyDead = true; continue; }
      const cell = this.cells[cy * this.w + cx];
      if (cell !== EMPTY) {
        { const o = this.tanks.find((t) => t.id === b.owner); if (o) o.wallHits = (o.wallHits || 0) + 1; }
        const back = Math.atan2(-b.vy, -b.vx);
        const broke = cell === BRICK && this.brickHp[cy * this.w + cx] <= 1;
        this._emit({ type: 'wallHit', team: b.team, owner: b.owner, bid: b.id, x: b.x, y: b.y, cx, cy, cell, broke });
        if (cell === BRICK) this._damageCell(cx, cy);
        this._sparks(b.x - b.vx * dt * 0.4, b.y - b.vy * dt * 0.4, back, cell === BRICK ? [1, 0.6, 0.3] : [0.85, 0.9, 1], 5);
        b.dead = true; anyDead = true; continue;
      }
      for (const t of this.tanks) {
        if (!t.alive || t.team === b.team) continue;
        if (Math.hypot(t.x - b.x, t.y - b.y) < T.radius + B.radius) {
          this._hitTank(t, b);
          b.dead = true; anyDead = true;
          break;
        }
      }
      if (b.life <= 0) { b.dead = true; anyDead = true; }
    }
    if (anyDead) this.bullets = this.bullets.filter((b) => !b.dead);
  }

  _damageCell(cx, cy) {
    const i = cy * this.w + cx;
    if (--this.brickHp[i] <= 0) {
      this.cells[i] = EMPTY;
      this._debris(cx + 0.5, cy + 0.5);
      this._emit({ type: 'wallBreak', x: cx, y: cy });
    }
  }

  _hitTank(t, b) {
    const killer = this.tanks.find((o) => o.id === b.owner) || null;
    if (killer) killer.hits++;
    t.hp -= T.damage;
    t.flash = 0.15;
    t.lastHit = { byTeam: b.team, time: this.battleTime, angle: Math.atan2(b.vy, b.vx) };
    this._emit({ type: 'hit', team: t.team, id: t.id, byTeam: b.team, byId: b.owner, bid: b.id, x: b.x, y: b.y, damage: T.damage, hp: t.hp });
    this._sparks(b.x, b.y, Math.atan2(b.vy, b.vx), [1, 0.95, 0.8], 8);
    if (t.hp <= 0) this._killTank(t, killer);
  }

  _killTank(t, killer) {
    t.alive = false; t.hp = 0; t.deaths++; t.speed = 0; t.wreckAge = 0; t.smokeT = 0;
    if (killer) killer.kills++;
    this._explosion(t.x, t.y, t.color);
    this._emit({
      type: 'kill',
      cause: killer ? 'tank' : 'zone',
      killerTeam: killer ? killer.team : null, killerName: killer ? killer.name : null,
      killerStrategy: killer ? killer.strategy.name : null,
      victimTeam: t.team, victimName: t.name, victimStrategy: t.strategy.name,
      x: t.x, y: t.y,
    });
  }

  // ---------------------------------------------------------------- 回合判定
  _checkEnd() {
    const n = this.teamCount;
    const hp = new Float64Array(n), cnt = new Uint8Array(n);
    let aliveTeams = 0;
    for (const t of this.tanks) if (t.alive) { hp[t.team] += t.hp; cnt[t.team]++; }
    for (let i = 0; i < n; i++) if (cnt[i]) aliveTeams++;
    if (aliveTeams <= 1) {
      let w = null;
      for (let i = 0; i < n; i++) if (cnt[i]) w = i;
      this._endRound(w, 'elimination');
      return;
    }
    if (this.battleTime >= CONFIG.round.timeLimit) {
      // 超时判胜 = 剩余血量比 × 参与度系数：本回合命中坦克不足 2 次的队伍打折（0 次 ×0.6，1 次 ×0.8，≥2 次 ×1）。
      // 不这样判的话，"躲满 90 秒保血量"就能赢，没人愿意交战。
      const hits = new Float64Array(n);
      for (const t of this.tanks) if (t.alive) hits[t.team] += t.hits;
      const judged = new Array(n).fill(null);
      let best = -1, bestTeam = null, tie = false;
      for (let i = 0; i < n; i++) {
        if (!cnt[i]) continue;
        const r = (hp[i] / (cnt[i] * T.maxHp)) * (0.6 + 0.4 * Math.min(1, hits[i] / 2));
        judged[i] = Math.round(r * 1000) / 1000;
        if (r > best + 1e-9) { best = r; bestTeam = i; tie = false; }
        else if (Math.abs(r - best) <= 1e-9) tie = true;
      }
      this._endRound(tie ? null : bestTeam, 'timeout', { judged, hits: [...hits] });
    }
  }

  _endRound(winner, reason, extra = {}) {
    this.state = 'over';
    this.winner = winner;
    this.reason = reason;
    this._emit({ type: 'roundEnd', winner, reason, ...extra });
  }

  // ---------------------------------------------------------------- 粒子特效
  _add(p) {
    if (this.particles.length > 2500) this.particles.shift();
    p.maxLife = p.life;
    this.particles.push(p);
  }

  _updateParticles(dt) {
    const ps = this.particles;
    let anyDead = false;
    for (const p of ps) {
      p.life -= dt;
      p.x += p.vx * dt; p.y += p.vy * dt;
      const k = Math.exp(-p.damp * dt);
      p.vx *= k; p.vy *= k;
      p.size = Math.max(0.01, p.size + p.grow * dt);
      p.rot += p.spin * dt;
      if (p.life <= 0) anyDead = true;
    }
    if (anyDead) this.particles = ps.filter((p) => p.life > 0);
  }

  _updateWrecks(dt) {
    for (const t of this.tanks) {
      if (t.alive) continue;
      t.wreckAge += dt;
      if (t.wreckAge < 7) {
        t.smokeT -= dt;
        if (t.smokeT <= 0) {
          t.smokeT = 0.11;
          this._add({ x: t.x + this.fx.float(-0.15, 0.15), y: t.y + this.fx.float(-0.15, 0.15), vx: this.fx.float(-0.15, 0.15), vy: -0.25 - this.fx.float(0, 0.3),
            life: this.fx.float(0.9, 1.7), size: this.fx.float(0.25, 0.4), grow: 0.55, color: [0.3, 0.3, 0.32], kind: 'smoke', damp: 1.2, rot: 0, spin: 0 });
        }
      }
    }
  }

  _explosion(x, y, color) {
    const fx = this.fx;
    this._add({ x, y, vx: 0, vy: 0, life: 0.2, size: 2.4, grow: 4, color: [1, 0.95, 0.8], kind: 'glow', damp: 0, rot: 0, spin: 0 });
    for (let i = 0; i < 24; i++) {
      const a = fx.float(0, TAU), s = fx.float(0.8, 4.8);
      this._add({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: fx.float(0.25, 0.7), size: fx.float(0.25, 0.6), grow: -0.5,
        color: fx.pick([[1, 0.55, 0.15], [1, 0.85, 0.3], [1, 0.3, 0.1], color]), kind: 'glow', damp: 3, rot: a, spin: 0 });
    }
    for (let i = 0; i < 14; i++) {
      const a = fx.float(0, TAU), s = fx.float(0.2, 1.2);
      this._add({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: fx.float(0.9, 1.9), size: fx.float(0.35, 0.55), grow: 0.6,
        color: [0.28, 0.27, 0.3], kind: 'smoke', damp: 1.4, rot: 0, spin: 0 });
    }
    for (let i = 0; i < 14; i++) {
      const a = fx.float(0, TAU), s = fx.float(3, 7.5);
      this._add({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: fx.float(0.35, 0.9), size: fx.float(0.1, 0.2), grow: 0,
        color: fx.pick([[0.18, 0.18, 0.2], [0.3, 0.3, 0.32], color]), kind: 'rect', damp: 2.5, rot: fx.float(0, TAU), spin: fx.float(-12, 12) });
    }
  }

  _sparks(x, y, angle, color, n) {
    const fx = this.fx;
    for (let i = 0; i < n; i++) {
      const a = angle + fx.float(-0.9, 0.9), s = fx.float(2, 6.5);
      this._add({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: fx.float(0.12, 0.35), size: fx.float(0.05, 0.12), grow: -0.1,
        color, kind: 'circle', damp: 4, rot: 0, spin: 0 });
    }
  }

  _muzzle(x, y, angle) {
    const fx = this.fx;
    this._add({ x, y, vx: 0, vy: 0, life: 0.07, size: 0.8, grow: 2, color: [1, 0.92, 0.6], kind: 'glow', damp: 0, rot: 0, spin: 0 });
    for (let i = 0; i < 5; i++) {
      const a = angle + fx.float(-0.35, 0.35), s = fx.float(3, 7);
      this._add({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: fx.float(0.08, 0.18), size: fx.float(0.15, 0.3), grow: -1,
        color: [1, 0.85, 0.45], kind: 'glow', damp: 3, rot: 0, spin: 0 });
    }
  }

  _debris(x, y) {
    const fx = this.fx;
    for (let i = 0; i < 10; i++) {
      const a = fx.float(0, TAU), s = fx.float(1, 4.5);
      this._add({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: fx.float(0.3, 0.8), size: fx.float(0.12, 0.24), grow: 0,
        color: fx.pick([[0.72, 0.36, 0.22], [0.5, 0.24, 0.15], [0.4, 0.2, 0.12]]), kind: 'rect', damp: 2.2, rot: fx.float(0, TAU), spin: fx.float(-10, 10) });
    }
    for (let i = 0; i < 4; i++) {
      this._add({ x, y, vx: fx.float(-0.4, 0.4), vy: fx.float(-0.4, 0.4), life: fx.float(0.4, 0.8), size: 0.35, grow: 0.5,
        color: [0.45, 0.35, 0.3], kind: 'smoke', damp: 1.5, rot: 0, spin: 0 });
    }
  }
}
