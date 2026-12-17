// 自训练型策略：参数化战术 + 安全优先决策。
// 通过 sweep.mjs 扫描 params，并用 check/rank 的历史结果选择更优版本。
const DEFAULT_PARAMS = {
  orbitDist: 4.2,
  approachSlack: 1.4,
  closeSlack: 1.3,
  alignMax: 0.14,
  alignAtDist: 0.7,
  noDodgeDist: 3.2,
  dodgeRadius: 1.05,
  dodgeHorizon: 0.9,
  memory: 16,
  fireMaxDist: 13,
};

export default {
  id: 'gptv6-1sol1217',
  name: 'gptv6.1sol1217',
  description: '基于威胁、锁圈和敌情的分层决策；参数可扫描并持续迭代。',
  params: DEFAULT_PARAMS,
  create(api, params) {
    const P = { ...DEFAULT_PARAMS, ...params };
    const mem = {
      side: api.rng.sign(), flipT: api.rng.float(1.5, 2.8),
      lastSeen: null, lastSeenT: -1e9, lastSound: null, lastSoundT: -1e9,
      startTeams: null, lureT: -1e9, spot: null,
    };
    const chooseTarget = (a, melee) => a.reduce((best, e) => {
      if (!best) return e;
      const score = (x) => (melee ? x.dist * 0.35 + x.hp * 0.035 - (x.hp < 35 ? 3 : 0) : x.dist);
      return score(e) < score(best) ? e : best;
    }, null);
    const latest = (a) => a.reduce((x, y) => (!x || y.t > x.t ? y : x), null);
    return {
      decide(obs) {
        const { self, dt } = obs;
        if (mem.startTeams === null) mem.startTeams = obs.aliveTeams;
        const melee = obs.aliveTeams >= 3 || mem.startTeams > 2;
        const enemy = chooseTarget(obs.enemies, melee);
        if (melee && !enemy && self.hp > 70 && obs.time < 8) {
          if (!mem.spot) mem.spot = api.defensiveSpot(self, 8);
          if (mem.spot) {
            const hold = api.navigate(self, mem.spot.x, mem.spot.y, { arrive: 1, timeout: 6 });
            if (!hold.arrived || obs.time < 5) return { turn: hold.turn, throttle: hold.throttle, aim: self.turret, fire: false,
              debug: { moveTo: hold.target, label: '占据掩体' } };
          }
        }
        const sound = latest(obs.sounds);
        if (sound && sound.t > mem.lastSoundT) { mem.lastSoundT = sound.t; mem.lastSound = sound.angle; }

        let aim = self.turret;
        let fire = false;
        if (enemy) {
          mem.lastSeen = { x: enemy.x, y: enemy.y };
          mem.lastSeenT = obs.time;
          aim = api.leadAngle(self.x, self.y, enemy.x, enemy.y, enemy.vx, enemy.vy);
          const err = Math.abs(api.angleDiff(self.turret, aim));
          const tol = Math.min(P.alignMax, P.alignAtDist / Math.max(enemy.dist, 1));
          fire = err < tol && (enemy.dist <= P.fireMaxDist || Math.hypot(enemy.vx, enemy.vy) < 1.1);
        } else if (mem.lastSeen && obs.time - mem.lastSeenT < 6) {
          aim = api.angleTo(self, mem.lastSeen);
        } else if (mem.lastSound !== null && obs.time - mem.lastSoundT < 8) {
          aim = mem.lastSound;
        }

        // 高威胁优先躲弹；近距离时以持续环绕和输出换取击杀速度。
        const mustDodge = obs.bullets.length > 0 || !enemy || enemy.dist > P.noDodgeDist || (melee && self.hp < 55);
        if (mustDodge) {
          const dodge = api.dodge(self, obs.bullets, { radius: melee ? 1.22 : P.dodgeRadius, horizon: melee ? 1.05 : P.dodgeHorizon });
          if (dodge) return { ...dodge, aim, fire, debug: { label: '躲避' } };
        }

        const zone = api.zoneAvoid(self, obs);
        if (zone && !self.inZone) return { ...zone, aim, fire: false, debug: { moveTo: zone.target, label: zone.label } };

        if (enemy && api.inZone(enemy.x, enemy.y, 1)) {
          mem.flipT -= dt;
          if (mem.flipT <= 0) { mem.side *= -1; mem.flipT = api.rng.float(1.5, 3); }
          const toEnemy = api.angleTo(self, enemy.x, enemy.y);
          let move;
          let label;
          if (zone) {
            move = zone; label = zone.label;
          } else if (enemy.dist > P.orbitDist + P.approachSlack) {
            move = api.navigate(self, enemy.x, enemy.y, { arrive: P.orbitDist }); label = '逼近';
          } else if (enemy.dist < P.orbitDist - P.closeSlack) {
            move = api.steerTo(self, toEnemy + Math.PI + mem.side * 0.55, 0.9, { dist: enemy.dist }); label = '拉开';
          } else {
            move = api.steerTo(self, toEnemy + mem.side * Math.PI / 2, 0.9); label = '环绕';
          }
          return { turn: move.turn, throttle: move.throttle, aim, fire, debug: { target: { x: enemy.x, y: enemy.y }, moveTo: move.target, label } };
        }

        const memory = obs.aliveTeams <= 2 && mem.startTeams > 2 ? 20 : (melee ? 6 : P.memory);
        const roam = api.roam(self, obs, { memory, breakWalls: true, minD: melee ? 6 : 4, maxD: melee ? 12 : 16, heardHold: melee ? 3 : 1.8, throttle: melee ? 0.75 : 1 });
        const lure = !enemy && obs.time - mem.lastSeenT > memory && obs.time - mem.lureT > 3
          && api.raycast(self.x, self.y, aim, 2, 0).hit === 'none';
        if (lure) { mem.lureT = obs.time; fire = true; }
        return { turn: roam.turn, throttle: roam.throttle, aim: roam.aim ?? aim, fire: !!roam.fire || fire,
          debug: { moveTo: roam.target, label: lure ? '诱敌搜索' : (roam.label ?? '搜索') } };
      },
    };
  },
};
