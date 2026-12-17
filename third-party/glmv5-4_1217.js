// ============================================================================
// 枪骑兵 lancer —— 之字控距 + 全程火力 + 全时躲弹（1v1 与混战双「优秀」，见 TRAINING_LOG.md）
//
// 实测得来的几条结论（每条都经过 40 场同种子 A/B，反例也记在日志里）：
//   1. 车体永不停车。不用 steerTo 做环绕/拉开——它翻边时原地掉头 1.1 秒、贴墙时顶着墙磨，停车 = 活靶。
//      交战时自己输出 turn/throttle：车头对准目标方向 θ 驶，前方有墙选净空侧，顶墙 0.5 秒就倒车脱困，
//      连续卡住交给 A*（api.navigate）绕。
//   2. "保持距离"用之字形而不是环绕：进入保持段时记下与敌人的切线方向直线驶（距离沿切线自然拉开），
//      超过上限再逼近，回来后再取切线……每秒左右变一次向，对手的匀速预判（api.leadAngle）经常打空。
//      持续环绕（匀速圆周）反而好打；"预测接近提前退"和"倒车拉开"实测都更差。
//   3. 躲弹用 api.dodge，而且**不管看不看得见射手**：飞行中的炮弹不关心视线。曾因"丢视线瞬间退出战斗
//      去寻路 → navigate 停车转向"而白挨多记冷枪。近距（< noDodgeDist）不躲：0.3 秒就到，不如先把对手打掉。
//   4. 炮塔独立于车体：躲弹、逼近、拉开全程预判瞄准，对齐就打；开火前查一次"炮口→预测点"不穿墙
//      （看得见 ≠ 打得着，提前角 + 炮口偏移会蹭到半路的墙角）。
//   5. 1v1 没敌人时诱敌固守（横移 + 炮塔预置枪声方向 + 定时开枪引人，对手循声而来先挨我的炮塔）；
//      混战里不诱敌（枪声把所有人都引来，实测 −18 分），也不主动追可见敌人（meleeHoldMax 大）：
//      让对手穿过开阔地来，我方以逸待劳；残局（开局 >2 方且只剩 ≤2 方）再主动出击。
//   6. θ 不依赖转向方向（orbitSide 与 arcSide 分离），否则翻边会让 θ 翻 180°、逐帧抖动。
//
// 决策优先级（每帧从上到下）：
//   1. 锁圈：圈外回圈；圈外敌人不追
//   2. 躲弹（远距；躲时炮塔照常打）
//   3. 交战（看得见敌人，或丢视线 lostKeep 秒内）：逼近 / 保持（之字）/ 拉开 三档
//   4. 没敌人：追目击/循声 → 诱敌固守 ↔ 探索（api.roam）
// 零 import：只用 obs 与 api。所有旋钮在 params 里（sweep.mjs 可扫）。
// ============================================================================
const DEFAULTS = {
  orbitDist: 6.0,       // 理想交战距离（保持段中心）
  approachSlack: 2.0,   // 超过 orbitDist + slack 才逼近（迟滞越宽之字腿越长，实测 ±2 比 ±1 好）
  closeSlack: 2.0,      // 低于 orbitDist - slack 才拉开（紧急）
  holdStraight: 1,      // 保持段：1 = 进入时记下切线方向后直线驶（之字形）；0 = 持续环绕
  band: 0.05,           // 车头相对 θ 的容差（弧度）：实测越窄越好，宽带画弧反而降低逼近/拉开速度
  orbitFlipMin: 3,      // 保持段环绕换向间隔（秒）下限
  orbitFlipMax: 6,      // 保持段环绕换向间隔（秒）上限
  meleeHoldMax: 13,     // 混战：目标距离超过此值才逼近（13 = 感知内不主动追，让对手来）
  lowHpFrac: 0.4,       // 混战：血量低于此比例且对手血量更高 → 用 lowHpOrbitDist 作为交战距离（让别的队伍互耗）
  lowHpOrbitDist: 8,
  alignMax: 0.15,       // 开火对齐阈值上限（弧度）
  alignAtDist: 0.6,     // 阈值随距离收紧：min(alignMax, alignAtDist / dist)；放宽到 0.22 实测 −10 分
  fireMaxDist: 12,      // 超过此距离不对移动目标开火
  slowSpeed: 1.0,       // 目标速度低于此值视为"基本静止"，任何距离都可开火
  checkPath: 1,         // 1：开火前检查炮口→预测点的弹道不穿墙
  noDodgeDist: 5,       // 敌人在此距离内不躲弹（炮弹 0.3 秒就到，先把对手打掉）
  dodgeRadius: 0.9,     // api.dodge radius
  dodgeHorizon: 0.75,   // api.dodge horizon
  lookAhead: 2.2,       // 前方查墙距离
  lostKeep: 0.4,        // 敌人消失后继续按最后位置机动的秒数（视线被墙角闪断时不退出战斗）
  memory: 10,           // 追击记忆（秒）
  chaseSound: 5,        // 这么久内听到枪声就去查看
  lureHoldMax: 12,      // 诱敌固守最长时间（秒），0 = 不诱敌只探索
  seekMax: 10,          // 探索最长时间（秒）
  lureInterval: 3,      // 诱敌开火最小间隔（秒）
  lureFire: 1,          // 1：固守时定时开枪引人（对手循声而来，我方炮塔已预置）；0：只守不开枪
  lureThrottle: 0.7,    // 固守时横移油门
  soundMemory: 30,      // 枪声方向作为"来袭方向"的有效期（秒）
  lureMelee: 0,         // 1：混战里也诱敌（实测 −18 分，别开）
  hpWeight: 0.03,       // 目标选择：对手每少 1 点血，等效近了多少格
};

export default {
  id: 'glmv5-4_1217',
  name: 'glmv5.4_1217',
  description: '之字控距（永不停车、每秒变向让预判落空）+ 全时躲弹 + 炮塔独立预判开火；1v1 诱敌固守以逸待劳，混战不诱敌不追击、择弱而击。',
  params: DEFAULTS,
  create(api, params) {
    const P = { ...DEFAULTS, ...(params || {}) };
    const HALF_PI = Math.PI / 2;
    const C = api.config;

    // 每回合重新建立的"记忆"
    const mem = {
      startTeams: null,
      arcSide: 1,          // 当前转向方向（只管车头怎么追上 θ）
      orbitSide: 1,        // 环绕方向（保持段取切线用），与 arcSide 分离
      orbitFlipT: 0,       // 下次环绕换向时刻
      stuckT: 0,           // 卡住累计（秒）
      stuckCount: 0,       // 3 秒内连续卡住次数（≥2 → 交给寻路）
      lastStuckT: -1e9,
      holdTheta: null,     // holdStraight：进入保持段时记下的切线方向
      revUntil: -1e9,      // 倒车脱困截止
      navUntil: -1e9,      // 用 navigate 绕障的截止时刻
      lastSeen: null,
      lastSeenT: -1e9,
      lastSoundT: -1e9,
      lastSoundAngle: 0,
      lureT: -1e9,
      mode: null,          // null=追击/探索(roam)  'lure'=诱敌固守  'seek'=探索
      modeT: 0,
      lastLabel: '',
      lastLogT: -1e9,
    };
    const latest = (arr) => arr.reduce((a, b) => (!a || b.t > a.t ? b : a), null);
    const towardCenter = (self, obs) => api.angleTo(self, obs.arena.w / 2, obs.arena.h / 2);
    // 关键分支打点：只在状态切换或间隔 ≥ 2 秒时打
    const say = (obs, self, key, msg) => {
      if (key !== mem.lastLabel || obs.time - mem.lastLogT > 2) {
        api.log(`${obs.time.toFixed(1)}s hp${Math.round(self.hp)} ${msg}`);
        mem.lastLabel = key; mem.lastLogT = obs.time;
      }
    };
    // 混战目标选择：择弱而击（血量低等效更近）；圈外的敌人不追
    const pickTarget = (obs) => {
      let best = null, bestScore = Infinity;
      for (const e of obs.enemies) {
        if (!api.inZone(e.x, e.y, 1)) continue;
        const s = e.dist + P.hpWeight * (e.hp - C.maxHp);
        if (s < bestScore) { bestScore = s; best = e; }
      }
      return best;
    };
    const clear = (self, ang) => api.raycast(self.x, self.y, ang, P.lookAhead, 0.38).hit !== 'wall';

    // ── 车头追踪 θ：满转向率追上并保持在 θ±band；永不停车 ────────────────
    // 返回 { turn, throttle, label }；自动处理：前方墙 → 选净空侧；顶墙太久 → 倒车脱困
    const arcSteer = (obs, self, theta, label) => {
      const delta = api.angleDiff(self.heading, theta);     // 转到 theta 还需要的角（正=顺时针）
      if (delta > P.band) mem.arcSide = 1;
      else if (delta < -P.band) mem.arcSide = -1;

      // 前方查墙：直前方堵 → 当前转向侧也堵就换另一侧
      if (!clear(self, self.heading)) {
        const sideP = clear(self, self.heading + 0.75), sideM = clear(self, self.heading - 0.75);
        if (mem.arcSide > 0 && !sideP && sideM) mem.arcSide = -1;
        else if (mem.arcSide < 0 && !sideM && sideP) mem.arcSide = 1;
      }

      // 卡住检测（脱困期间不累计）：顶着墙或原地不动
      if (obs.time >= mem.revUntil) {
        if (self.blocked > 0.3 || self.speed < 0.4) mem.stuckT += obs.dt;
        else mem.stuckT = Math.max(0, mem.stuckT - obs.dt * 2);
      }
      if (mem.stuckT > 0.5) {
        mem.revUntil = obs.time + 0.7; mem.stuckT = 0;
        mem.stuckCount = (obs.time - mem.lastStuckT < 3) ? mem.stuckCount + 1 : 1;
        mem.lastStuckT = obs.time;
        if (mem.stuckCount >= 2) { mem.navUntil = obs.time + 2.0; mem.stuckCount = 0; }   // 连续卡住 → 交给 A* 寻路
        mem.orbitSide = -mem.orbitSide;                      // 顶墙 = 这个环绕方向走不通，换向
        say(obs, self, 'rev', `${label}·卡住倒车`);
      }

      if (obs.time < mem.revUntil) return { turn: -mem.arcSide, throttle: -1, label: `${label}·倒车` };
      return { turn: mem.arcSide, throttle: 1, label };
    };

    return {
      decide(obs) {
        const { self } = obs;
        if (mem.startTeams === null) mem.startTeams = obs.aliveTeams;   // 开局阵营数：残局 = 开局 >2 方且只剩 ≤2 方
        const melee = mem.startTeams > 2;

        const snd = latest(obs.sounds);
        if (snd && snd.t > mem.lastSoundT) { mem.lastSoundT = snd.t; mem.lastSoundAngle = snd.angle; }

        // ── 目标与瞄准（所有分支共用）──────────────────────────
        const en = pickTarget(obs);
        let aim, fire = false;
        if (en) {
          mem.lastSeen = { x: en.x, y: en.y };
          mem.lastSeenT = obs.time;
          aim = api.leadAngle(self.x, self.y, en.x, en.y, en.vx, en.vy);
          const err = Math.abs(api.angleDiff(self.turret, aim));
          const tol = Math.min(P.alignMax, P.alignAtDist / Math.max(en.dist, 1));
          const slow = Math.hypot(en.vx, en.vy) < P.slowSpeed;
          fire = err < tol && (en.dist < P.fireMaxDist || slow);
          // 弹道检查：炮口 → 预测点 的连线不能穿墙
          if (fire && P.checkPath) {
            const t = en.dist / C.bulletSpeed;
            const px = en.x + en.vx * t, py = en.y + en.vy * t;
            const mx = self.x + Math.cos(self.turret) * 0.72, my = self.y + Math.sin(self.turret) * 0.72;
            const ddx = px - mx, ddy = py - my, L = Math.hypot(ddx, ddy);
            if (L > 0.1) {
              const k = (L + 0.3) / L;
              if (!api.hasLineOfSight(mx, my, mx + ddx * k, my + ddy * k)) fire = false;
            }
          }
        }

        // ── 1. 锁圈：圈外立刻回圈；靠边且快收缩时边打边进圈 ──────
        const zm = api.zoneAvoid(self, obs);
        if (zm && self.inZone === false) { say(obs, self, '进圈', '圈外→进圈'); return { ...zm, aim, fire, debug: { moveTo: zm.target, label: zm.label } }; }

        // ── 1b. 躲弹：不管看不看得见射手（飞行中的炮弹不关心视线）；躲时炮塔照常瞄准开火 ──
        if ((!en || en.dist > P.noDodgeDist) && obs.bullets.length) {
          const d = api.dodge(self, obs.bullets, { radius: P.dodgeRadius, horizon: P.dodgeHorizon });
          if (d) { say(obs, self, '躲避', `躲避 d=${en ? en.dist.toFixed(1) : '-'}`); return { ...d, aim, fire, debug: { label: '躲避' } }; }
        }

        // ── 2. 交战：看得见敌人，或刚丢视线（lostKeep 秒内）按最后位置继续 ──
        const seen = en ? en : (obs.time - mem.lastSeenT < P.lostKeep && mem.lastSeen
          ? { x: mem.lastSeen.x, y: mem.lastSeen.y, dist: Math.hypot(mem.lastSeen.x - self.x, mem.lastSeen.y - self.y), hp: undefined } : null);
        if (seen) {
          mem.mode = null;
          const toEnemy = api.angleTo(self, seen.x, seen.y);
          if (zm) return { ...zm, aim, fire, debug: { target: { x: seen.x, y: seen.y }, moveTo: zm.target, label: zm.label } };

          // 混战不主动追（holdMax 大）：让对手穿过开阔地来；残血且打不过 → 拉大交战距离
          const losing = melee && self.hp < P.lowHpFrac * C.maxHp && (seen.hp === undefined || seen.hp > self.hp);
          const orbitD = losing ? P.lowHpOrbitDist : P.orbitDist;
          const holdMax = losing ? P.lowHpOrbitDist + P.approachSlack : (melee ? P.meleeHoldMax : P.orbitDist + P.approachSlack);
          let theta, label;
          if (seen.dist > holdMax) { theta = toEnemy; label = '逼近'; mem.holdTheta = null; }
          else {
            if (obs.time > mem.orbitFlipT) { mem.orbitSide = -mem.orbitSide; mem.orbitFlipT = obs.time + api.rng.float(P.orbitFlipMin, P.orbitFlipMax); }
            const emergency = seen.dist < orbitD - P.closeSlack;
            if (P.holdStraight && !emergency) {
              // 保持段：进入时记下切线方向直线驶（距离沿切线自然拉开 → 超过上限再逼近 → 之字形）
              if (mem.holdTheta === null) mem.holdTheta = toEnemy + mem.orbitSide * HALF_PI;
              theta = mem.holdTheta;
            } else { mem.holdTheta = null; theta = toEnemy + Math.PI; }
            label = emergency ? (losing ? '拉开·残血' : '拉开') : '保持';
          }

          let move;
          if (obs.time < mem.navUntil) {
            // 连续卡住 → A* 寻路：逼近时去敌人那，拉开/保持时去背敌方向的空格
            let tx = seen.x, ty = seen.y, arrive = P.orbitDist;
            if (label !== '逼近') { const p = api.evadePoint(self, toEnemy + Math.PI, 5); tx = p.x; ty = p.y; arrive = 1.5; }
            const m = api.navigate(self, tx, ty, { arrive });
            move = { turn: m.turn, throttle: m.throttle, label: `${label}·寻路` };
          } else {
            move = arcSteer(obs, self, theta, label);
          }
          say(obs, self, move.label, `${move.label} d=${seen.dist.toFixed(1)}${fire ? ' FIRE' : ''}`);
          return { turn: move.turn, throttle: move.throttle, aim, fire,
            debug: { target: { x: seen.x, y: seen.y }, label: move.label } };
        }

        // ── 3. 没敌人 ───────────────────────────────────────────
        const sinceSeen = obs.time - mem.lastSeenT;
        const sinceSound = obs.time - mem.lastSoundT;
        const endgame = obs.aliveTeams <= 2 && melee;
        const memory = endgame ? 20 : P.memory;
        const chase = sinceSeen < memory || sinceSound < P.chaseSound;
        const allowLure = (!melee || endgame || P.lureMelee) && P.lureHoldMax > 0;

        if (chase) {
          mem.mode = null;
        } else if (!mem.mode) {
          mem.mode = allowLure ? 'lure' : 'seek'; mem.modeT = obs.time;
        } else if (obs.time - mem.modeT > (mem.mode === 'lure' ? P.lureHoldMax : P.seekMax)) {
          mem.mode = (mem.mode === 'lure' || !allowLure) ? 'seek' : 'lure';
          mem.modeT = obs.time;
        }

        // 诱敌开火：炮口前方 2 格无墙才开
        let lure = false;
        if (allowLure && P.lureFire && !chase && obs.time - mem.lureT > P.lureInterval
            && api.raycast(self.x, self.y, self.turret, 2, 0).hit === 'none') {
          lure = true;
          mem.lureT = obs.time;
        }

        // 来袭方向：最近枪声方向，否则地图中心
        const incoming = sinceSound < P.soundMemory ? mem.lastSoundAngle : towardCenter(self, obs);

        if (!chase && mem.mode === 'lure' && obs.time >= mem.navUntil) {
          // 固守：车体垂直于来袭方向慢速来回（steerTo 的缺口跟随器会绕开近处的墙），炮塔在来袭方向 ±0.5 弧度扫描
          if (obs.time > mem.orbitFlipT) { mem.orbitSide = -mem.orbitSide; mem.orbitFlipT = obs.time + api.rng.float(2, 4); }
          const m = api.steerTo(self, incoming + mem.orbitSide * HALF_PI, P.lureThrottle);
          say(obs, self, '诱敌', '诱敌固守');
          return { turn: m.turn, throttle: m.throttle,
            aim: incoming + Math.sin(obs.time * 1.2) * 0.5, fire: lure,
            debug: { label: '诱敌固守' } };
        }

        // 追击 / 探索：api.roam；炮塔朝上次目击 / 枪声 / 来袭方向
        const r = api.roam(self, obs, { memory, breakWalls: true, minD: 4 });
        let aimH;
        if (sinceSeen < 6 && mem.lastSeen) aimH = api.angleTo(self, mem.lastSeen);
        else aimH = incoming + Math.sin(obs.time * 1.5) * 0.8;
        say(obs, self, r.label ?? '搜索', r.label ?? (mem.mode === 'seek' ? '探索' : '搜索'));
        return { turn: r.turn, throttle: r.throttle, aim: r.aim ?? aimH, fire: !!r.fire || lure,
          debug: { moveTo: r.target, label: lure ? '诱敌' : (r.label ?? (mem.mode === 'seek' ? '探索' : '搜索')) } };
      },
    };
  },
};
