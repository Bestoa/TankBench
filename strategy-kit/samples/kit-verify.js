// ============================================================================
// 验证·AI新作 —— 控距环绕 + 持续火力 + 诱敌固守
// 思路（对应规范第 11.0 节经验法则）：
//   1. 躲弹时不停火：炮塔独立于车体，侧闪的同时继续预判开火（火力密度 > 射击洁癖）
//   2. 5 格内不躲弹：炮弹 0.3 秒就到，横移来不及，不如先把对手打掉；持续环绕本身就是横向机动
//   3. 没有敌人信息时"诱敌固守"：原地横向慢速机动、炮塔预置在来袭方向，每 3 秒朝空处开一枪，
//      让对手循声而来——逼近的一方要穿过开阔地，守着的一方先开火；固守太久没动静再去探索
//   4. 有敌人时控距环绕：以对手为圆心环绕并随机换边，让预判失效；太近拉开、太远逼近
//   5. 追击/探索用 api.roam，砖墙挡路就轰开；炮塔预置到枪声或上次目击方向
// 零 import：只用 obs 与 api。
// ============================================================================
export default {
  id: 'kit-verify',
  name: '验证·AI新作',
  description: '控距环绕 + 持续火力 + 诱敌固守：躲弹不停火，中距环绕机动，预判射击；无人信息时开枪诱敌、以逸待劳。',
  create(api) {
    const HALF_PI = Math.PI / 2;
    // ── 可调参数 ──────────────────────────────────────────────
    const P = {
      orbitDist: 4.5,      // 理想交战距离
      approachSlack: 1.5,  // 超过 orbitDist + slack 才逼近
      closeSlack: 1.5,     // 低于 orbitDist - slack 才拉开
      alignMax: 0.15,      // 开火对齐阈值上限（弧度）
      alignAtDist: 0.6,    // 对齐阈值随距离收紧：阈值 = min(alignMax, alignAtDist / dist)
      fireMaxDist: 12,     // 超过此距离不对移动目标开火
      noDodgeDist: 5,      // 敌人在此距离内不躲弹
      slowSpeed: 1.0,      // 目标速度低于此值视为"基本静止"，任何距离都可开火
      memory: 10,          // 追击记忆（秒）：这么久内见过敌人就去最后目击位置
      chaseSound: 5,       // 这么久内听到枪声就去查看
      lureHoldMax: 12,     // 诱敌固守最长时间（秒），超时改为探索
      seekMax: 10,         // 探索最长时间（秒），超时回到诱敌固守
      lureInterval: 3,     // 诱敌开火的最小间隔（秒）
      soundMemory: 30,     // 枪声方向作为"来袭方向"的有效期（秒）
    };

    // 每回合重新建立的"记忆"
    const mem = {
      side: api.rng.sign(),
      flipT: api.rng.float(1.5, 3),
      lastSeen: null,
      lastSeenT: -1e9,
      lastSoundT: -1e9,
      lastSoundAngle: 0,
      lureT: -1e9,
      mode: null,          // null=追击/探索(roam)  'lure'=诱敌固守  'seek'=探索
      modeT: 0,
    };
    const nearest = (arr) => arr.reduce((a, b) => (!a || b.dist < a.dist ? b : a), null);
    const latest = (arr) => arr.reduce((a, b) => (!a || b.t > a.t ? b : a), null);
    const towardCenter = (self, obs) => api.angleTo(self, obs.arena.w / 2, obs.arena.h / 2);

    return {
      decide(obs) {
        const { self, dt } = obs;
        const en = nearest(obs.enemies);
        const snd = latest(obs.sounds);
        if (snd && snd.t > mem.lastSoundT) { mem.lastSoundT = snd.t; mem.lastSoundAngle = snd.angle; }

        // ── 瞄准（有敌人时所有分支共用）──────────────────────────
        let aim, fire = false;
        if (en) {
          mem.lastSeen = { x: en.x, y: en.y };
          mem.lastSeenT = obs.time;
          aim = api.leadAngle(self.x, self.y, en.x, en.y, en.vx, en.vy);
          const err = Math.abs(api.angleDiff(self.turret, aim));
          const tol = Math.min(P.alignMax, P.alignAtDist / Math.max(en.dist, 1));
          const slow = Math.hypot(en.vx, en.vy) < P.slowSpeed;
          fire = err < tol && (en.dist < P.fireMaxDist || slow);
        }

        // ── 躲弹（远距才躲；躲时炮塔照常瞄准、对齐就打）──────────
        if (!en || en.dist > P.noDodgeDist) {
          const d = api.dodge(self, obs.bullets);
          if (d) return { ...d, aim, fire, debug: { label: '躲避' } };
        }

        // ── 锁圈：圈外立刻回圈；靠边且快收缩时边打边进圈 ──────────────
        const zm = api.zoneAvoid(self, obs);
        if (zm && self.inZone === false) return { ...zm, aim, fire, debug: { moveTo: zm.target, label: zm.label } };

        // ── 有敌人：逼近 / 环绕 / 拉开（圈外的敌人不追）──────────────
        if (en && api.inZone(en.x, en.y, 1)) {
          mem.mode = null;
          mem.flipT -= dt;
          if (mem.flipT <= 0) { mem.side *= -1; mem.flipT = api.rng.float(1.5, 3); }
          const toEnemy = api.angleTo(self, en.x, en.y);

          if (zm) return { ...zm, aim, fire, debug: { target: { x: en.x, y: en.y }, moveTo: zm.target, label: zm.label } };
          let move, label;
          if (en.dist > P.orbitDist + P.approachSlack) {
            move = api.navigate(self, en.x, en.y, { arrive: P.orbitDist });
            label = '逼近';
          } else if (en.dist < P.orbitDist - P.closeSlack) {
            move = api.steerTo(self, toEnemy + Math.PI + mem.side * 0.7, 0.9);
            label = '拉开';
          } else {
            move = api.steerTo(self, toEnemy + mem.side * HALF_PI, 0.9);
            label = '环绕';
          }
          return { turn: move.turn, throttle: move.throttle, aim, fire,
            debug: { target: { x: en.x, y: en.y }, moveTo: move.target, label } };
        }

        // ── 没敌人 ───────────────────────────────────────────────
        const sinceSeen = obs.time - mem.lastSeenT;
        const sinceSound = obs.time - mem.lastSoundT;
        const memory = obs.aliveTeams <= 2 ? 20 : P.memory;
        const chase = sinceSeen < memory || sinceSound < P.chaseSound;

        if (chase) {
          mem.mode = null;
        } else if (!mem.mode) {
          mem.mode = 'lure'; mem.modeT = obs.time;
        } else if (obs.time - mem.modeT > (mem.mode === 'lure' ? P.lureHoldMax : P.seekMax)) {
          mem.mode = mem.mode === 'lure' ? 'seek' : 'lure';
          mem.modeT = obs.time;
        }

        // 诱敌开火：炮口前方 2 格无墙才开（避免打墙浪费冷却）
        let lure = false;
        if (!chase && obs.time - mem.lureT > P.lureInterval
            && api.raycast(self.x, self.y, self.turret, 2, 0).hit === 'none') {
          lure = true;
          mem.lureT = obs.time;
        }

        // 来袭方向：最近枪声方向，否则地图中心（对手出生点与我家中心对称）
        const incoming = sinceSound < P.soundMemory ? mem.lastSoundAngle : towardCenter(self, obs);

        if (!chase && mem.mode === 'lure') {
          // 固守：车体垂直于来袭方向慢速来回，炮塔在来袭方向 ±0.5 弧度扫描
          mem.flipT -= dt;
          if (mem.flipT <= 0) { mem.side *= -1; mem.flipT = api.rng.float(1, 2); }
          const m = api.steerTo(self, incoming + mem.side * HALF_PI, 0.4);
          return { turn: m.turn, throttle: m.throttle,
            aim: incoming + Math.sin(obs.time * 1.2) * 0.5, fire: lure,
            debug: { label: '诱敌固守' } };
        }

        // 追击 / 探索：api.roam；炮塔朝上次目击 / 枪声 / 来袭方向
        const r = api.roam(self, obs, { memory, breakWalls: true, minD: 4 });
        let aimH;
        if (sinceSeen < 6 && mem.lastSeen) aimH = api.angleTo(self, mem.lastSeen);
        else aimH = incoming + Math.sin(obs.time * 1.5) * 0.8;   // incoming 已含"最近枪声方向"
        return { turn: r.turn, throttle: r.throttle, aim: r.aim ?? aimH, fire: !!r.fire || lure,
          debug: { moveTo: r.target, label: lure ? '诱敌' : (r.label ?? (mem.mode === 'seek' ? '探索' : '搜索')) } };
      },
    };
  },
};
