// 规范符合性测试：本文件只依据 STRATEGY_SPEC.md 编写（未阅读框架代码），用于验证规范自洽。
// 它不是游戏的一部分；AI 作者可把它当作"第二个示例"。
export default {
  id: 'spec-hunter',
  name: '规范测试·猎手',
  description: '控距 6~9 格游走 + 预判开火；残血找掩体；循声巡逻、破墙追击。',
  create(api) {
    const mem = { cover: null, coverT: -1e9 };
    const HALF_PI = Math.PI / 2;
    return {
      decide(obs) {
        const { self } = obs;
        const C = api.config;

        // 1) 躲弹优先
        const dodgeCmd = api.dodge(self, obs.bullets);
        if (dodgeCmd) return { ...dodgeCmd, aim: self.turret, debug: { label: '躲避' } };

        const en = obs.enemies.reduce((a, b) => (!a || b.dist < a.dist ? b : a), null);
        if (en) {
          const want = api.leadAngle(self.x, self.y, en.x, en.y, en.vx, en.vy);
          const fire = Math.abs(api.angleDiff(self.turret, want)) < 0.08;
          const target = { x: en.x, y: en.y };

          // 残血：找能挡住敌人视线的掩体
          if (self.hp < C.maxHp * 0.4) {
            if (!mem.cover || obs.time - mem.coverT > 4) {
              mem.cover = api.coverFrom(self, en.x, en.y, 7);
              mem.coverT = obs.time;
            }
            if (mem.cover) {
              const m = api.navigate(self, mem.cover.x, mem.cover.y);
              return { turn: m.turn, throttle: m.throttle, aim: want, fire, debug: { target, moveTo: m.target, label: '掩体' } };
            }
          }

          if (en.dist < 5) {
            // 太近：背向敌人走（身后不远时 steerTo 会自动倒车）
            const away = api.angleTo(en, self);
            const m = api.steerTo(self, away, 1, { dist: en.dist });
            return { ...m, aim: want, fire, debug: { target, moveTo: { x: self.x + Math.cos(away) * 2, y: self.y + Math.sin(away) * 2 }, label: '拉开' } };
          }
          if (en.dist > 9) {
            const m = api.navigate(self, en.x, en.y, { arrive: 8 });
            return { turn: m.turn, throttle: m.throttle, aim: want, fire, debug: { target, moveTo: m.target, label: '逼近' } };
          }
          // 射程内：垂直于敌人方向左右横移
          const side = Math.sin(obs.time * 1.3) >= 0 ? 1 : -1;
          const a = api.angleTo(self, en) + side * HALF_PI;
          const m = api.steerTo(self, a, 0.6);
          return { ...m, aim: want, fire, debug: { target, moveTo: { x: self.x + Math.cos(a) * 2, y: self.y + Math.sin(a) * 2 }, label: '游走' } };
        }

        // 2) 没看见敌人
        if (self.hp < C.maxHp * 0.5) {
          const c = api.coverFrom(self, obs.arena.w / 2, obs.arena.h / 2, 6);
          if (c) {
            const m = api.navigate(self, c.x, c.y);
            return { turn: m.turn, throttle: m.throttle, aim: self.heading + Math.sin(obs.time) * 0.8, debug: { moveTo: m.target, label: '休整' } };
          }
        }
        const r = api.roam(self, obs, { memory: 10, breakWalls: true });
        return {
          turn: r.turn, throttle: r.throttle, aim: r.aim ?? self.heading + Math.sin(obs.time * 1.7), fire: !!r.fire,
          debug: { moveTo: r.target, label: r.label },
        };
      },
    };
  },
};
