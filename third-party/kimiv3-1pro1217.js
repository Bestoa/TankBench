// ============================================================================
// 猎影 Ares —— 预判火力 + 控距环绕 + 混战脱战
// 决策顺序：持续瞄准开火 → 躲弹 → 锁圈 → 交战/脱战 → 追击/诱敌。
// 零 import；所有随机性来自 api.rng。
// ============================================================================
const DEFAULTS = {
  orbitDist: 9.5,
  approachSlack: 1.5,
  closeSlack: 1.4,
  combatThrottle: 0.9,
  orbitRadial: 0.35,
  alignMax: 0.15,
  alignAtDist: 0.6,
  fireMaxDist: 11,
  slowSpeed: 1.0,
  noDodgeDist: 4.5,
  dodgeRadius: 0.9,
  dodgeHorizon: 0.75,
  memory: 10,
  endgameMemory: 20,
  chaseSound: 5,
  targetLock: 0.8,
  weakBonus: 0.035,
  crowdDist: 8,
  retreatDist: 6,
  retreatHold: 1.8,
  lureHoldMax: 12,
  seekMax: 10,
  lureInterval: 3,
  soundMemory: 30,
};

export default {
  id: 'kimiv3-1pro1217',
  name: 'kimiv3.1pro1217',
  description: '躲弹不停火，弱目标锁定与中距环绕；混战避免循声入场，被夹击时有控制地脱战。',
  params: DEFAULTS,

  create(api, params) {
    const P = { ...DEFAULTS, ...params };
    const HALF_PI = Math.PI / 2;
    const mem = {
      startTeams: null,
      side: api.rng.sign(),
      flipT: api.rng.float(1.5, 3),
      targetId: null,
      targetT: -1e9,
      lastSeen: null,
      lastSeenT: -1e9,
      lastSoundT: -1e9,
      lastSoundAngle: 0,
      lureT: -1e9,
      mode: null,
      modeT: 0,
      retreat: null,
      retreatT: -1e9,
      label: '',
      logT: -1e9,
    };

    const nearest = (arr) => arr.reduce((a, b) => (!a || b.dist < a.dist ? b : a), null);
    const latest = (arr) => arr.reduce((a, b) => (!a || b.t > a.t ? b : a), null);
    const note = (obs, label) => {
      if (label !== mem.label && obs.time - mem.logT > 0.8) {
        api.log(`${label} hp=${Math.round(obs.self.hp)} 敌=${obs.enemies.length}`);
        mem.logT = obs.time;
      }
      mem.label = label;
    };

    function pickTarget(obs) {
      if (!obs.enemies.length) {
        mem.targetId = null;
        return null;
      }
      const locked = obs.enemies.find((e) => e.id === mem.targetId);
      if (locked && obs.time - mem.targetT < P.targetLock) return locked;
      let best = null;
      let bestScore = Infinity;
      for (const e of obs.enemies) {
        // 近距离优先，残血目标可抵消一段距离；保持目标可避免炮塔来回甩动。
        const score = e.dist - (obs.self.maxHp - e.hp) * P.weakBonus
          - (locked && e.id === locked.id ? 1.5 : 0);
        if (score < bestScore) { best = e; bestScore = score; }
      }
      mem.targetId = best.id;
      mem.targetT = obs.time;
      return best;
    }

    return {
      decide(obs) {
        const { self, dt } = obs;
        if (mem.startTeams === null) mem.startTeams = obs.aliveTeams;
        const en = pickTarget(obs);
        const closeEnemy = nearest(obs.enemies);
        const snd = latest(obs.sounds);
        if (snd && snd.t > mem.lastSoundT) {
          mem.lastSoundT = snd.t;
          mem.lastSoundAngle = snd.angle;
        }

        // 所有机动作战分支共用同一套预判瞄准，躲弹也不损失火力。
        let aim = self.turret;
        let fire = false;
        if (en) {
          mem.lastSeen = { x: en.x, y: en.y };
          mem.lastSeenT = obs.time;
          aim = api.leadAngle(self.x, self.y, en.x, en.y, en.vx, en.vy);
          const err = Math.abs(api.angleDiff(self.turret, aim));
          const tol = Math.min(P.alignMax, P.alignAtDist / Math.max(en.dist, 1));
          const slow = Math.hypot(en.vx, en.vy) < P.slowSpeed;
          fire = err < tol && (en.dist < P.fireMaxDist || slow);
        } else if (obs.bullets.length) {
          // 没看见射手时，至少把炮塔转到来弹方向，而不是呆住。
          aim = obs.bullets[0].angle + Math.PI;
        }

        // 近距离炮弹已来不及侧闪，保持环绕并优先击毁对手。
        if (!closeEnemy || closeEnemy.dist > P.noDodgeDist) {
          const d = api.dodge(self, obs.bullets, {
            radius: P.dodgeRadius,
            horizon: P.dodgeHorizon,
          });
          if (d) {
            note(obs, '躲避');
            return { ...d, aim, fire, debug: { label: '躲避' } };
          }
        }

        const zm = api.zoneAvoid(self, obs);
        if (zm && self.inZone === false) {
          note(obs, '进圈');
          return { ...zm, aim, fire, debug: { moveTo: zm.target, label: '进圈' } };
        }

        if (en && api.inZone(en.x, en.y, 1)) {
          mem.mode = null;
          mem.flipT -= dt;
          if (mem.flipT <= 0) {
            mem.side *= -1;
            mem.flipT = api.rng.float(1.5, 3);
          }
          if (zm) {
            note(obs, zm.label || '靠圈内');
            return { ...zm, aim, fire, debug: { target: en, moveTo: zm.target, label: zm.label } };
          }

          // 多方仍存活时，不在两个近敌之间站桩；退开让他们互耗，同时持续输出。
          const crowded = mem.startTeams > 2 && obs.aliveTeams > 2
            && obs.enemies.length > 1 && closeEnemy.dist < P.crowdDist;
          if (crowded) {
            if (!mem.retreat || obs.time - mem.retreatT > P.retreatHold) {
              const away = api.angleTo(self, closeEnemy) + Math.PI;
              const p = api.evadePoint(self, away + mem.side * 0.35, P.retreatDist);
              mem.retreat = p;
              mem.retreatT = obs.time;
            }
            const m = api.navigate(self, mem.retreat.x, mem.retreat.y, { arrive: 0.8, timeout: 4 });
            note(obs, '夹击脱战');
            return { turn: m.turn, throttle: m.throttle, aim, fire,
              debug: { target: en, moveTo: m.target, label: '夹击脱战' } };
          }
          mem.retreat = null;

          const toEnemy = api.angleTo(self, en);
          let move;
          let label;
          if (en.dist > P.orbitDist + P.approachSlack) {
            move = api.navigate(self, en.x, en.y, { arrive: P.orbitDist });
            label = '逼近';
          } else if (en.dist < P.orbitDist - P.closeSlack) {
            move = api.steerTo(self, toEnemy + mem.side * (HALF_PI + P.orbitRadial), P.combatThrottle);
            label = '拉开';
          } else {
            const radial = en.dist > P.orbitDist ? -P.orbitRadial : P.orbitRadial;
            move = api.steerTo(self, toEnemy + mem.side * (HALF_PI + radial), P.combatThrottle);
            label = '环绕';
          }
          note(obs, label);
          return { turn: move.turn, throttle: move.throttle, aim, fire,
            debug: { target: en, moveTo: move.target, label } };
        }

        // 没敌人：1v1 可循声；混战前期只听方向，不主动闯进别人的战场。
        const sinceSeen = obs.time - mem.lastSeenT;
        const sinceSound = obs.time - mem.lastSoundT;
        const endgame = mem.startTeams > 2 && obs.aliveTeams <= 2;
        const memory = endgame ? P.endgameMemory : P.memory;
        const allowSound = mem.startTeams === 2 || endgame;
        const chase = sinceSeen < memory || (allowSound && sinceSound < P.chaseSound);

        if (chase) {
          mem.mode = null;
        } else if (!mem.mode) {
          mem.mode = 'lure';
          mem.modeT = obs.time;
        } else if (obs.time - mem.modeT > (mem.mode === 'lure' ? P.lureHoldMax : P.seekMax)) {
          mem.mode = mem.mode === 'lure' ? 'seek' : 'lure';
          mem.modeT = obs.time;
        }

        const incoming = sinceSound < P.soundMemory
          ? mem.lastSoundAngle
          : api.angleTo(self, obs.arena.w / 2, obs.arena.h / 2);
        let lure = false;
        if (!chase && (mem.startTeams === 2 || endgame)
            && obs.time - mem.lureT > P.lureInterval
            && api.raycast(self.x, self.y, self.turret, 2, 0).hit === 'none') {
          lure = true;
          mem.lureT = obs.time;
        }

        if (!chase && mem.mode === 'lure') {
          mem.flipT -= dt;
          if (mem.flipT <= 0) {
            mem.side *= -1;
            mem.flipT = api.rng.float(1, 2);
          }
          const m = api.steerTo(self, incoming + mem.side * HALF_PI, 0.4);
          note(obs, '诱敌固守');
          return { turn: m.turn, throttle: m.throttle,
            aim: incoming + Math.sin(obs.time * 1.2) * 0.5, fire: lure,
            debug: { label: '诱敌固守' } };
        }

        const r = api.roam(self, obs, {
          memory,
          listen: allowSound,
          breakWalls: true,
          minD: 4,
        });
        const aimH = sinceSeen < 6 && mem.lastSeen
          ? api.angleTo(self, mem.lastSeen)
          : incoming + Math.sin(obs.time * 1.5) * 0.8;
        const label = r.label || (mem.mode === 'seek' ? '探索' : '搜索');
        note(obs, label);
        return { turn: r.turn, throttle: r.throttle, aim: r.aim ?? aimH,
          fire: !!r.fire || lure, debug: { moveTo: r.target, label } };
      },
    };
  },
};
