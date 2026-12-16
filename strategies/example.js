// 中性示例 —— 与 strategy-kit/STRATEGY_SPEC.md 第 9 节的示例完全相同（由 tools/build-spec.mjs 同步）。
// 零 import：只使用 decide(obs) 收到的 obs 和 create(api) 收到的 api。
export default {
  id: 'example',
  name: '中性示例',
  description: '规范的最小实现，也是标准测试的基线：先躲炮弹，看见敌人就预判开火并逼近到 4 格站桩输出，没目标时巡逻搜索。',
  create(api) {
    // 这里是你的"记忆"：每回合开始时重新创建
    const mem = { lastEnemy: null };
    return {
      decide(obs) {
        const { self } = obs;

        // 1) 优先躲避即将命中的炮弹
        const dodgeCmd = api.dodge(self, obs.bullets);
        if (dodgeCmd) {
          return { ...dodgeCmd, aim: self.turret, fire: false, debug: { label: '躲避' } };
        }

        // 1b) 锁圈外：先回圈（圈外每秒掉血，比追敌人更要紧）
        const zm = api.zoneAvoid(self, obs);
        if (zm && self.inZone === false) return { ...zm, aim: self.turret, fire: false, debug: { moveTo: zm.target, label: zm.label } };

        // 2) 有可见敌人：预判瞄准，开到 4 格外停下开火
        const en = obs.enemies.reduce((a, b) => (!a || b.dist < a.dist ? b : a), null);
        if (en && api.inZone(en.x, en.y, 1)) {                     // 敌人在圈外：不追出去，让它被锁圈收拾
          mem.lastEnemy = { x: en.x, y: en.y, t: obs.time };
          const aim = api.leadAngle(self.x, self.y, en.x, en.y, en.vx, en.vy);
          const aligned = Math.abs(api.angleDiff(self.turret, aim)) < 0.1;
          if (zm) return { ...zm, aim, fire: aligned, debug: { target: { x: en.x, y: en.y }, moveTo: zm.target, label: zm.label } };   // 靠边且快收缩：边打边进圈
          const move = api.navigate(self, en.x, en.y, { arrive: 4 });
          return {
            turn: move.turn, throttle: move.throttle, aim, fire: aligned,
            debug: { target: { x: en.x, y: en.y }, moveTo: move.target, label: '进攻' },
          };
        }

        // 3) 没看见敌人：追上次目击位置 → 循枪声 → 探索没去过的区域；炮塔左右扫
        const r = api.roam(self, obs, { memory: 8 });
        const aim = r.aim ?? (mem.lastEnemy
          ? api.angleTo(self, mem.lastEnemy) + Math.sin(obs.time) * 0.6
          : self.heading + Math.sin(obs.time * 1.3) * 1.2);
        return {
          turn: r.turn, throttle: r.throttle, aim, fire: !!r.fire,
          debug: { moveTo: r.target, label: r.label ?? '搜索' },
        };
      },
    };
  },
};
