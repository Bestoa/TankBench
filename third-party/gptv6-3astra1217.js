// 战术家：车身横置，等对方开火后再选择加速方向。炮塔独立跟踪。
const defaults = { range: 8, lead: 0.83, hold: 95, clearance: 0.61 };
const clamp = x => Math.max(-1, Math.min(1, x));

export default {
  id: 'gptv6-3astra1217', name: 'gptv6.3astra1217',
  description: '推演前进和倒车的弹道净空，横置车身反击；混战先守侧翼，残局追击。',
  params: defaults,
  create(api, params) {
    const P = { ...defaults, ...params };
    let seen, heard, mode, startTeams;
    const diff = api.angleDiff;

    // 车头取两个切线方向中较近者，不必掉头就能向两侧移动。
    function broadside(s, angle) {
      const delta = diff(s.heading, angle);
      return { turn: clamp((delta - Math.sign(delta || 1) * Math.PI / 2) * 8), throttle: 0 };
    }

    // 只推演可能进入车体可达区域的弹；逐帧模拟加减速、转弯与分轴撞墙。
    function evade(obs, base) {
      const { self: s, dt, walls, arena: { w } } = obs;
      const threats = obs.bullets.filter(b => {
        const dx = s.x - b.x, dy = s.y - b.y;
        return dx*b.vx + dy*b.vy > 0 && Math.abs(dx*b.vy - dy*b.vx) < 14 * (0.7 + b.dist * 0.26);
      });
      if (!threats.length) return null;
      const free = (x, y) => {
        const l = Math.floor(x - 0.39999), r = Math.floor(x + 0.39999);
        const u = w * Math.floor(y - 0.39999), d = w * Math.floor(y + 0.39999);
        return !(walls[u+l] || walls[u+r] || walls[d+l] || walls[d+r]);
      };
      const steps = Math.ceil(Math.max(...threats.map(b => b.dist)) / (10.6 * dt)) + 1;
      function margin(turn, throttle) {
        let x = s.x, y = s.y, h = s.heading, v = s.speed, min = P.clearance ** 2;
        const target = throttle * (throttle < 0 ? 2.2 : 3.4);
        for (let i = 1; i <= steps; i++) {
          h += turn * 2.8 * dt;
          v += clamp((target - v) / (10 * dt)) * 10 * dt;
          const nx = x + Math.cos(h)*v*dt, ny = y + Math.sin(h)*v*dt;
          if (free(nx, y)) x = nx;
          if (free(x, ny)) y = ny;
          for (const b of threats) {
            const dx = x - b.x - b.vx*i*dt, dy = y - b.y - b.vy*i*dt;
            min = Math.min(min, dx*dx + dy*dy);
          }
        }
        return min;
      }
      let best = margin(base.turn, base.throttle), move = null;
      if (best < P.clearance ** 2) {
        for (const turn of [0, -1, 1]) for (const throttle of [1, -1]) {
          const score = margin(turn, throttle);
          if (score > best) { best = score; move = { turn, throttle }; }
          if (best >= P.clearance ** 2) return move;
        }
      }
      return move;
    }

    return { decide(obs) {
      const { self: s, time, arena, enemies, sounds } = obs;
      startTeams ??= obs.aliveTeams;
      const sound = sounds[sounds.length - 1];
      if (sound && (!heard || sound.t > heard.t)) {
        heard = { x: s.x + sound.dist*Math.cos(sound.angle), y: s.y + sound.dist*Math.sin(sound.angle), t: sound.t };
      }
      const center = api.angleTo(s, arena.w/2, arena.h/2);
      const priority = e => e.dist + 1.7*Math.abs(diff(s.turret, e.angle)) - (e.hp <= 22 ? 3 : 0);
      const en = enemies.reduce((a,b) => !a || priority(b) < priority(a) ? b : a, null);
      let aim = center, fire = false;
      if (en) {
        // 用精确极坐标还原位置；扣除炮口偏移和发射帧的位移。
        const x = s.x + en.dist*Math.cos(en.angle), y = s.y + en.dist*Math.sin(en.angle);
        seen = { x, y, t: time };
        const sx = s.x + s.vx*obs.dt, sy = s.y + s.vy*obs.dt;
        let distance = en.dist;
        for (let i = 0; i < 3; i++) {
          const t = Math.max(0, distance - 0.72) / 14 * P.lead;
          const dx = x + en.vx*t - sx, dy = y + en.vy*t - sy;
          aim = Math.atan2(dy, dx);
          distance = Math.hypot(dx, dy);
        }
        fire = Math.abs(diff(s.turret, aim)) < 3.8*obs.dt + 0.18/en.dist;
      } else if (seen && time - seen.t < 4) aim = api.angleTo(s, seen);
      else if (heard && time - heard.t < 6) aim = api.angleTo(s, heard);

      const guard = obs.aliveTeams > 2 && time < P.hold;
      let move = api.zoneAvoid(s, obs, { margin: 1, lead: 7 });
      let label = '进圈';
      if (!move) {
        if (en || guard) {
          move = broadside(s, en ? en.angle : aim);
          label = en ? '横置反击' : '警戒';
          if (en && !guard && en.dist > P.range && api.inZone(seen.x, seen.y, 1)) {
            move = api.navigate(s, seen.x, seen.y, { arrive: P.range - 1 });
            label = '推进';
          }
        } else {
          move = api.roam(s, obs, { memory: startTeams > 2 ? 18 : 9, minD: 4 });
          label = move.label || '搜索';
        }
      }
      const dodge = obs.bullets.length && evade(obs, move);
      if (dodge) { move = dodge; label = '躲弹反击'; }
      if (mode !== label) { mode = label; api.log(label); }
      return { turn: move.turn, throttle: move.throttle, aim, fire,
        debug: { target: en ? seen : undefined, moveTo: move.target, label } };
    } };
  }
};
