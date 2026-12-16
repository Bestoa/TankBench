// ============================================================================
// 防守型 Demo「守望者」—— 规范第 8 节的参考实现。
// 目标：用位置换血量——守在开口最少的"死角"（射口少、不易被绕后），炮塔提前对准来袭方向，
//       见敌即打；打不过就换位 / 找掩体；对手贴身时横向机动并开火。
// 决策优先级（每帧从上到下，命中即返回）：
//   1. 躲即将命中的炮弹                                           api.dodge
//   2. 瞄准：有敌人 → 预判、对齐且（距离 < 7 或目标基本静止）才开火
//            否则朝上次目击 / 最新枪声 / 地图中心方向 ±0.6 弧度扫描
//   3. 残局（开局 > 2 方且 aliveTeams ≤ 2）：放弃固守，主动出击   api.roam({ breakWalls })
//   4. 残血且有敌人：去能挡住视线的掩体                           api.coverFrom
//   5. 换阵地：残血；或敌人贴到 6 格内而自己血量不占优（守方不硬拼） api.defensiveSpot(exclude)
//   6. 没阵地 → 用 api.defensiveSpot 选一个死角并进驻
//      走不到（navigate 超时）→ 拉黑该格换下一个                     api.navigate
//   7. 驻守：炮塔朝来袭方向扫描；敌人逼近 8 格内则车体垂直于敌人做横向机动；守 20 秒没动静就换位
// 零 import：只用 obs 与 api。
// ============================================================================
export default {
  id: 'demo-defense',
  name: '防守演示·守望者',
  description: '进驻死角固守，炮塔封锁来袭方向；近身横向机动开火，残血换位/找掩体，残局出击。',
  create(api) {
    // 每回合重新建立的"记忆"
    const mem = { spot: null, bad: new Set(), holdT: 0, mode: 'setup', lastSeen: null, lastSeenT: -1e9, jiggleT: 0, jiggleDir: 1, startTeams: null };
    const nearest = (arr) => arr.reduce((a, b) => (!a || b.dist < a.dist ? b : a), null);
    const latest = (arr) => arr.reduce((a, b) => (!a || b.t > a.t ? b : a), null);
    const key = (x, y) => `${Math.floor(x)},${Math.floor(y)}`;

    return {
      decide(obs) {
        const { self, dt } = obs;
        if (mem.startTeams === null) mem.startTeams = obs.aliveTeams;   // 开局阵营数：残局 = 只剩 ≤ 2 方且开局不止 2 方
        const C = api.config;

        const en = nearest(obs.enemies);
        if (en) { mem.lastSeen = { x: en.x, y: en.y }; mem.lastSeenT = obs.time; mem.holdT = 0; }
        const recentSeen = obs.time - mem.lastSeenT < 15 && mem.lastSeen;

        // ── 1. 躲弹 ───────────────────────────────────────────────
        const dodgeCmd = api.dodge(self, obs.bullets);
        if (dodgeCmd) return { ...dodgeCmd, aim: self.turret, fire: false, debug: { label: '躲避' } };

        // ── 1b. 锁圈：圈外立刻回圈 ─────────────────────────────────
        const zm = api.zoneAvoid(self, obs);
        if (zm && self.inZone === false) return { ...zm, aim: self.turret, fire: false, debug: { moveTo: zm.target, label: zm.label } };

        // ── 2. 瞄准 ───────────────────────────────────────────────
        let aim, fire = false;
        if (en && api.inZone(en.x, en.y, 1)) {                           // 圈外的敌人不追、不瞄（它要么进来要么被锁圈淘汰）
          aim = api.leadAngle(self.x, self.y, en.x, en.y, en.vx, en.vy);
          // 对齐阈值随距离收紧：远处 0.08 弧度的偏差会蹭到射口边上的墙
          const aligned = Math.abs(api.angleDiff(self.turret, aim)) < Math.min(0.08, 0.45 / en.dist);
          const targetSlow = Math.hypot(en.vx, en.vy) < 1.2;
          fire = aligned && (en.dist < 7 || targetSlow);     // 7 格外飞行 >0.5 秒，移动目标基本打不中
        } else {
          const base = recentSeen ? api.angleTo(self, mem.lastSeen)
            : obs.sounds.length ? latest(obs.sounds).angle
            : api.angleTo(self, obs.arena.w / 2, obs.arena.h / 2);
          aim = base + Math.sin(obs.time * 0.9) * 0.6;        // 在来袭方向 ±0.6 弧度扫描
        }

        // ── 2b. 锁圈靠边 / 快收缩：先挪进圈；原阵地若在下一步圈外就放弃它 ──
        if (zm) {
          if (mem.spot && !api.inZone(mem.spot.x, mem.spot.y, 2.5)) { mem.bad.add(key(mem.spot.x, mem.spot.y)); mem.spot = null; mem.mode = 'relocate'; }
          return { ...zm, aim, fire, debug: { target: en ? { x: en.x, y: en.y } : undefined, moveTo: zm.target, label: zm.label } };
        }

        // ── 3. 残局：主动出击（开局不止 2 方、现在只剩 ≤ 2 方；1v1 从头就是单挑，按固守流程走）──
        if (obs.aliveTeams <= 2 && mem.startTeams > 2) {
          const r = api.roam(self, obs, { memory: 12, breakWalls: true, minD: 4 });
          return { turn: r.turn, throttle: r.throttle, aim: r.aim ?? aim, fire: r.fire || fire,
            debug: { target: en ? { x: en.x, y: en.y } : undefined, moveTo: r.target,
              label: r.label === '搜索' ? '残局出击' : r.label } };
        }

        // ── 4. 残血 + 有敌人：掩体 ────────────────────────────────
        if (en && self.hp < C.maxHp * 0.4) {
          const cover = api.coverFrom(self, en.x, en.y, 7);
          if (cover) {
            const m = api.navigate(self, cover.x, cover.y);
            return { turn: m.turn, throttle: m.throttle, aim, fire,
              debug: { target: { x: en.x, y: en.y }, moveTo: m.target, label: '掩体' } };
          }
        }

        // ── 5. 换阵地：残血；或敌人贴到 6 格内而自己血量不占优（守方不硬拼）────
        const losing = en && en.dist < 6 && self.hp <= en.hp + C.damage;
        if (mem.mode !== 'relocate' && (self.hp < C.maxHp * 0.4 || losing)) { mem.mode = 'relocate'; mem.spot = null; }

        // ── 6. 选阵地并进驻 ───────────────────────────────────────
        if (!mem.spot) {
          const s = api.defensiveSpot(self, 8, mem.bad);
          mem.spot = s ? { x: s.x, y: s.y } : { x: self.x, y: self.y };
          mem.holdT = 0;
        }
        const d = Math.hypot(mem.spot.x - self.x, mem.spot.y - self.y);
        if (d > 0.6) {
          const m = api.navigate(self, mem.spot.x, mem.spot.y, { timeout: 8 });
          if (m.arrived && d > 0.6) {                         // 走不到：拉黑这个格子
            mem.bad.add(key(mem.spot.x, mem.spot.y));
            mem.spot = null;
          }
          return { turn: m.turn, throttle: m.throttle, aim, fire,
            debug: { target: en ? { x: en.x, y: en.y } : undefined, moveTo: mem.spot,
              label: mem.mode === 'relocate' ? '转移' : '进驻' } };
        }

        // ── 7. 驻守 ───────────────────────────────────────────────
        mem.mode = 'hold';
        mem.holdT += dt;
        if (mem.holdT > 20) {                                 // 守太久没动静：换个阵地
          mem.bad.add(key(mem.spot.x, mem.spot.y));
          mem.spot = null; mem.mode = 'relocate';
        }
        // 车体朝向：有敌人时垂直于敌人（前后机动 = 横向移动，能躲弹）；否则朝来袭方向
        const face = en ? api.angleTo(self, en) + Math.PI / 2
          : recentSeen ? api.angleTo(self, mem.lastSeen) : api.angleTo(self, obs.arena.w / 2, obs.arena.h / 2);
        const turn = Math.max(-1, Math.min(1, api.angleDiff(self.heading, face) * 2));
        // 敌人逼近到 8 格内：横向来回机动（留在阵地附近，又让对手难以命中）
        let throttle = 0, label = en ? '开火' : '驻守';
        if (en && en.dist < 8) {
          mem.jiggleT -= dt;
          if (mem.jiggleT <= 0) { mem.jiggleDir = -mem.jiggleDir; mem.jiggleT = api.rng.float(0.5, 0.9); }
          throttle = 0.8 * mem.jiggleDir;
          label = '横向机动';
        }
        return { turn, throttle, aim, fire,
          debug: { target: en ? { x: en.x, y: en.y } : undefined, label } };
      },
    };
  },
};
