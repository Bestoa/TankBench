// ============================================================================
// 进攻型 Demo「突袭者」—— 规范第 7 节的参考实现。
// 目标：主动找到敌人 → 逼近到 4 格 → 环绕缠斗并预判开火。
// 决策优先级（每帧从上到下，命中即返回）：
//   1. 躲即将命中的炮弹           api.dodge
//   2. 看得见敌人：预判瞄准开火   api.leadAngle / api.angleDiff
//      距离 > 6 逼近(api.navigate) / 2.5~6 环绕(api.steerTo) / < 2.5 倒车拉开
//   3. 看不见敌人：追上次目击 → 循枪声 → 探索；砖墙挡路就轰开   api.roam({ breakWalls })
//      炮塔朝上次目击位置或最新枪声方向，随时准备开火
// 零 import：只用 obs 与 api。
// ============================================================================
export default {
  id: 'demo-attack',
  name: '进攻演示·突袭者',
  description: '主动追击：循声/破墙逼近，4 格内环绕缠斗，预判射击，优先躲弹。',
  create(api) {
    // 每回合重新建立的"记忆"
    const mem = { side: api.rng.sign(), flipT: 2, lastSeen: null, lastSeenT: -1e9, startTeams: null };
    const HALF_PI = Math.PI / 2;
    const nearest = (arr) => arr.reduce((a, b) => (!a || b.dist < a.dist ? b : a), null);
    const latest = (arr) => arr.reduce((a, b) => (!a || b.t > a.t ? b : a), null);

    return {
      decide(obs) {
        const { self, dt } = obs;
        if (mem.startTeams === null) mem.startTeams = obs.aliveTeams;   // 开局阵营数：残局 = 只剩 ≤ 2 方且开局不止 2 方（1v1 从头就是单挑，不算残局）

        // ── 1. 躲弹 ───────────────────────────────────────────────
        const dodgeCmd = api.dodge(self, obs.bullets);
        if (dodgeCmd) return { ...dodgeCmd, aim: self.turret, fire: false, debug: { label: '躲避' } };

        // ── 1b. 锁圈：圈外立刻回圈（圈外每秒掉血）；靠边且快收缩时边打边进圈 ──
        const zm = api.zoneAvoid(self, obs);
        if (zm && self.inZone === false) return { ...zm, aim: self.turret, fire: false, debug: { moveTo: zm.target, label: zm.label } };

        // ── 2. 看得见敌人：缠斗（敌人在圈外就不追出去，让锁圈收拾它）──────
        const en = nearest(obs.enemies);
        if (en && api.inZone(en.x, en.y, 1)) {
          mem.lastSeen = { x: en.x, y: en.y };
          mem.lastSeenT = obs.time;
          const aim = api.leadAngle(self.x, self.y, en.x, en.y, en.vx, en.vy);
          const fire = Math.abs(api.angleDiff(self.turret, aim)) < 0.12;   // 对齐就打：火力密度比精准洁癖更重要

          // 环绕方向每 1.5~3 秒随机翻转一次，让对手难以预判
          mem.flipT -= dt;
          if (mem.flipT <= 0) { mem.side *= -1; mem.flipT = api.rng.float(1.5, 3); }

          if (zm) return { ...zm, aim, fire, debug: { target: { x: en.x, y: en.y }, moveTo: zm.target, label: zm.label } };   // 靠边且快收缩：边打边进圈
          let move, label;
          if (en.dist > 6) {
            move = api.navigate(self, en.x, en.y, { arrive: 4 });           // 逼近到 4 格
            label = '逼近';
          } else if (en.dist < 2.5) {
            move = api.steerTo(self, api.angleTo(en, self), 0.9, { dist: en.dist }); // 贴脸：倒车拉开
            label = '拉开';
          } else {
            const orbit = api.angleTo(self, en) + mem.side * HALF_PI;        // 以敌人为圆心环绕
            move = api.steerTo(self, orbit, 0.9);
            label = '环绕';
          }
          return { turn: move.turn, throttle: move.throttle, aim, fire,
            debug: { target: { x: en.x, y: en.y }, moveTo: move.target, label } };
        }

        // ── 3. 看不见敌人：搜索（残局时记忆更久、追得更狠）──────────
        const memory = obs.aliveTeams <= 2 && mem.startTeams > 2 ? 20 : 10;
        const r = api.roam(self, obs, { memory, breakWalls: true, minD: 4 });

        let aim;
        if (obs.time - mem.lastSeenT < 6 && mem.lastSeen) aim = api.angleTo(self, mem.lastSeen);
        else if (obs.sounds.length) aim = latest(obs.sounds).angle;
        else aim = self.heading + Math.sin(obs.time * 1.8) * 1.0;
        return { turn: r.turn, throttle: r.throttle, aim: r.aim ?? aim, fire: !!r.fire,
          debug: { moveTo: r.target, label: r.label ?? '搜索' } };
      },
    };
  },
};
