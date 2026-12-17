// ============================================================================
// apex —— 远距风筝 + 混战保命 + 残局收割
//
// 1v1（以及混战残局，只剩 2 方时）：
//   保持 ~11 格远距环绕并持续预判射击；太近就先拉开（< 7 格改横向环绕躲弹），
//   躲弹时炮塔照常瞄准开火。远距让对手的提前量更难命中，同时我们靠持续火力逼它躲。
//
// 4 方混战（开局不止 2 方且还活着 ≥ 3 方）：
//   目标是"活到前二"：敌人远（> hideDist）时找开口少的阵地隐蔽，不主动接战；
//   敌人贴近时朝远离所有敌人的方向撤离；只有在 2 个方向以上被夹时才横向闪。
//   只剩 2 方后立刻切回 1v1 打法收割。
//
// 通用：锁圈靠边/收缩时优先回圈；没看见敌人时追最后目击 / 循声 / 探索并破墙。
// 零 import：只用 obs 与 api。
// ============================================================================
export default {
  id: 'dpv4-1flash1214',
  name: 'dpv4.1flash1214',
  description: '1v1 远距风筝并持续预判射击；混战先隐蔽保命、被夹时多敌撤离，残局再主动收割。',
  params: {
    // 1v1 / 残局
    orbitDist: 11,
    approachSlack: 1.2,
    closeSlack: 2,
    orbitClose: 7,
    fleeOut: 1.8,
    moveThrottle: 0.9,
    alignMax: 0.13,
    alignAtDist: 0.55,
    fireMaxDist: 13,
    slowSpeed: 1,
    noDodgeDist: 0,
    dodgeRadius: 0.95,
    dodgeHorizon: 0.85,
    flipMin: 1,
    flipMax: 2.2,
    smartFlee: 1,
    memory: 20,
    breakWalls: true,
    targetHold: 1.5,
    switchDelta: 1.5,
    // 混战
    meleeOrbitDist: 12,
    meleeApproachSlack: 1.2,
    meleeCloseSlack: 2,
    meleeFleeOut: 2,
    meleeEscape: 1,
    meleeEscapeSide: 0.6,
    meleeFireMaxDist: 13,
    meleeHide: 1,
    hideDist: 10,
    hideSpotR: 5,
  },
  create(api, params) {
    const P = {
      orbitDist: 11,
      approachSlack: 1.2,
      closeSlack: 2,
      orbitClose: 7,
      fleeOut: 1.8,
      moveThrottle: 0.9,
      alignMax: 0.13,
      alignAtDist: 0.55,
      fireMaxDist: 13,
      slowSpeed: 1,
      noDodgeDist: 0,
      dodgeRadius: 0.95,
      dodgeHorizon: 0.85,
      flipMin: 1,
      flipMax: 2.2,
      smartFlee: 1,
      memory: 20,
      breakWalls: true,
      targetHold: 1.5,
      switchDelta: 1.5,
      meleeOrbitDist: 12,
      meleeApproachSlack: 1.2,
      meleeCloseSlack: 2,
      meleeFleeOut: 2,
      meleeEscape: 1,
      meleeEscapeSide: 0.6,
      meleeFireMaxDist: 13,
      meleeHide: 1,
      hideDist: 10,
      hideSpotR: 5,
      ...params,
    };
    const HALF_PI = Math.PI / 2;
    const mem = {
      side: api.rng.sign(),                     // 当前环绕/撤离侧
      flipT: api.rng.float(P.flipMin, P.flipMax),
      lastSeen: null,
      lastSeenT: -1e9,
      lastSoundT: -1e9,
      lastSoundAngle: 0,
      startTeams: null,                         // 开局阵营数（残局判定用；1v1 恒不算残局）
      targetId: null,                           // 目标迟滞
      targetSince: -1e9,
      hideSpot: null,                           // 混战隐蔽阵地
      hideBad: new Set(),
      endgameLogged: false,
    };
    const nearest = (arr) => arr.reduce((a, b) => (!a || b.dist < a.dist ? b : a), null);
    const latest = (arr) => arr.reduce((a, b) => (!a || b.t > a.t ? b : a), null);

    return {
      decide(obs) {
        const { self, dt } = obs;
        if (mem.startTeams === null) {
          mem.startTeams = obs.aliveTeams;
          api.log(mem.startTeams > 2 ? `混战 ${mem.startTeams} 方：先保命` : '1v1：远距风筝');
        }
        // 开局 > 2 方且只剩 ≤ 2 方 = 残局（1v1 从头就是单挑，不算残局）
        const melee = mem.startTeams > 2 && obs.aliveTeams > 2;
        if (mem.startTeams > 2 && obs.aliveTeams <= 2 && !mem.endgameLogged) {
          mem.endgameLogged = true;
          api.log('残局：主动出击');
        }
        const fleeOut = melee ? P.meleeFleeOut : P.fleeOut;
        const closeSlack = melee ? P.meleeCloseSlack : P.closeSlack;
        const orbDist = melee ? P.meleeOrbitDist : P.orbitDist;
        const approachSlack = melee ? P.meleeApproachSlack : P.approachSlack;

        // ── 目标选择（迟滞：避免多个敌人时每帧换目标导致原地打转）──────
        let en = nearest(obs.enemies);
        if (en) {
          const cur = obs.enemies.find((e) => e.id === mem.targetId) || null;
          if (P.targetHold > 0 && cur && obs.time - mem.targetSince <= P.targetHold
              && !(en.dist < cur.dist - P.switchDelta)) {
            en = cur;
          } else {
            mem.targetId = en.id;
            mem.targetSince = obs.time;
          }
        }
        const snd = latest(obs.sounds);
        if (snd && snd.t > mem.lastSoundT) { mem.lastSoundT = snd.t; mem.lastSoundAngle = snd.angle; }

        // ── 瞄准（所有分支共用；躲弹时也照常瞄准开火）──────────────
        let aim, fire = false;
        if (en) {
          mem.lastSeen = { x: en.x, y: en.y };
          mem.lastSeenT = obs.time;
          aim = api.leadAngle(self.x, self.y, en.x, en.y, en.vx, en.vy);
          const err = Math.abs(api.angleDiff(self.turret, aim));
          const tol = Math.min(P.alignMax, P.alignAtDist / Math.max(en.dist, 1));
          const slow = Math.hypot(en.vx, en.vy) < P.slowSpeed;
          const fireMax = melee ? P.meleeFireMaxDist : P.fireMaxDist;
          fire = err < tol && (en.dist < fireMax || slow);
        }

        // ── 躲弹（与火力并行：炮塔独立于车体）──────────────────────
        if (!en || en.dist > P.noDodgeDist) {
          const d = api.dodge(self, obs.bullets, { radius: P.dodgeRadius, horizon: P.dodgeHorizon });
          if (d) return { ...d, aim, fire, debug: { label: '躲避' } };
        }

        // ── 锁圈：靠边/收缩时优先进圈，途中继续瞄准开火 ────────────
        const zm = api.zoneAvoid(self, obs);
        if (zm) return { ...zm, aim, fire,
          debug: { target: en ? { x: en.x, y: en.y } : undefined, moveTo: zm.target, label: zm.label } };

        // ── 混战保命：敌人尚远时隐蔽固守，不主动去接战 ──────────────
        if (melee && P.meleeHide && (!en || en.dist > P.hideDist)) {
          if (mem.hideSpot && !api.inZone(mem.hideSpot.x, mem.hideSpot.y, 2.5)) {
            mem.hideBad.add(`${Math.floor(mem.hideSpot.x)},${Math.floor(mem.hideSpot.y)}`);
            mem.hideSpot = null;
          }
          if (!mem.hideSpot) {
            const s = api.defensiveSpot(self, P.hideSpotR, mem.hideBad);
            mem.hideSpot = s ? { x: s.x, y: s.y } : null;
          }
          if (mem.hideSpot) {
            const hd = Math.hypot(mem.hideSpot.x - self.x, mem.hideSpot.y - self.y);
            if (hd > 0.7) {
              const m = api.navigate(self, mem.hideSpot.x, mem.hideSpot.y, { timeout: 6 });
              if (m.arrived && hd > 0.7) {                    // 走不到：拉黑，换下一个阵地
                mem.hideBad.add(`${Math.floor(mem.hideSpot.x)},${Math.floor(mem.hideSpot.y)}`);
                mem.hideSpot = null;
              }
              return { turn: m.turn, throttle: m.throttle, aim, fire,
                debug: { moveTo: mem.hideSpot, label: '隐蔽' } };
            }
            // 到达：横向小幅机动（别站死成靶子），炮塔照常瞄准开火
            mem.flipT -= dt;
            if (mem.flipT <= 0) { mem.side *= -1; mem.flipT = api.rng.float(0.8, 1.8); }
            const base = en ? api.angleTo(self, en.x, en.y) : api.angleTo(self, obs.arena.w / 2, obs.arena.h / 2);
            const m = api.steerTo(self, base + mem.side * HALF_PI, 0.35);
            return { turn: m.turn, throttle: m.throttle, aim, fire,
              debug: { moveTo: mem.hideSpot, label: '隐蔽' } };
          }
        }

        // ── 有敌人：逼近 / 环绕 / 拉开 ──────────────────────────
        if (en && api.inZone(en.x, en.y, 1)) {
          mem.flipT -= dt;
          if (mem.flipT <= 0) { mem.side *= -1; mem.flipT = api.rng.float(P.flipMin, P.flipMax); }
          const toEnemy = api.angleTo(self, en.x, en.y);
          let move, label;
          if (en.dist > orbDist + approachSlack) {
            move = api.navigate(self, en.x, en.y, { arrive: orbDist });
            label = '逼近';
          } else if (en.dist < orbDist - closeSlack) {
            // 太近：保持速度拉开；1v1 在更近时改为横向环绕（躲避预判）
            const fo = (!melee && P.orbitClose > 0 && en.dist < P.orbitClose) ? 0 : fleeOut;
            let sd = mem.side;
            if (P.smartFlee) {
              // 两侧候选里选离当前车头更近的一侧：不在原地掉头
              const a1 = toEnemy + (HALF_PI + fo);
              const a2 = toEnemy - (HALF_PI + fo);
              sd = Math.abs(api.angleDiff(self.heading, a1)) <= Math.abs(api.angleDiff(self.heading, a2)) ? 1 : -1;
            }
            let fleeAngle = toEnemy + sd * (HALF_PI + fo);
            if (melee && P.meleeEscape) {
              // 混战撤离：朝远离所有可见敌人加权质心的方向（避免逃进别人的枪口）
              let ax = 0, ay = 0;
              for (const e of obs.enemies) {
                const d2 = e.dist * e.dist + 0.25;
                ax += (self.x - e.x) / d2;
                ay += (self.y - e.y) / d2;
              }
              if (Math.abs(ax) + Math.abs(ay) > 1e-6) fleeAngle = Math.atan2(ay, ax) + sd * P.meleeEscapeSide;
            }
            move = api.steerTo(self, fleeAngle, P.moveThrottle);
            label = '拉开';
          } else {
            move = api.steerTo(self, toEnemy + mem.side * HALF_PI, P.moveThrottle);
            label = '环绕';
          }
          return { turn: move.turn, throttle: move.throttle, aim, fire,
            debug: { target: { x: en.x, y: en.y }, moveTo: move.target, label } };
        }

        // ── 没看见敌人：追击 / 循声 / 探索（残局追得更狠）─────────────
        const memory = obs.aliveTeams <= 2 && mem.startTeams > 2 ? 20 : P.memory;
        const r = api.roam(self, obs, { memory, breakWalls: !!P.breakWalls, minD: 4 });
        let aimH;
        if (obs.time - mem.lastSeenT < 6 && mem.lastSeen) aimH = api.angleTo(self, mem.lastSeen);
        else if (obs.time - mem.lastSoundT < 6) aimH = mem.lastSoundAngle;
        else aimH = self.heading + Math.sin(obs.time * 1.6) * 1.2;
        return { turn: r.turn, throttle: r.throttle, aim: r.aim ?? aimH, fire: !!r.fire,
          debug: { moveTo: r.target, label: r.label ?? '搜索' } };
      },
    };
  },
};
