// ============================================================================
// 新策略模板 —— 从这里开始写你的策略。
//   1. 复制本文件为 strategy-kit/<id>.js（或运行 node strategy-kit/new.mjs <id>）
//   2. 把 id / name 改成你的；按 STRATEGY_SPEC.md 填写 decide
//   3. 运行 node strategy-kit/check.mjs <id>.js 看是否达到标准（STRATEGY_STANDARD.md）
//
// 下面的逻辑就是规范第 9 节的"最小示例"：躲弹 → 对可见敌人预判开火并逼近到 4 格 → 巡逻。
// 它大约能达到「可用」等级；要达到「良好/优秀」，参考规范第 6 节行为配方与第 11.0 节经验法则。
// 零 import：只用 obs 与 api。
// ============================================================================
export default {
  id: 'mybot',                       // 唯一 id：1~32 位字母、数字、_ 或 -
  name: '我的机器人',                 // 显示在下拉框、坦克标签、记分板
  description: '一句话描述你的打法',
  create(api) {
    // 你的"记忆"：每回合开始时重新创建
    const mem = { lastEnemy: null };
    return {
      decide(obs) {                  // 每个模拟步（1/60 秒）调用一次，必须同步返回命令
        const { self } = obs;

        // 1) 优先躲避即将命中的炮弹
        const dodgeCmd = api.dodge(self, obs.bullets);
        if (dodgeCmd) return { ...dodgeCmd, aim: self.turret, fire: false, debug: { label: '躲避' } };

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

        // 3) 没看见敌人：追上次目击 → 循枪声 → 探索；炮塔左右扫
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
