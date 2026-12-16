// 赛制：N 回合制，每回合换随机地图；回合胜者 +1 分，最终分高者夺冠
import { World } from './world.js';

export class Match {
  /**
   * @param {(settings:{teams:number, strategyIds:string[], rounds:number, seed:string}) => void} getSettings
   * @param {Map<string, object>} registry 策略注册表 id → 策略对象
   */
  constructor(getSettings, registry) {
    this.getSettings = getSettings;
    this.registry = registry;
    this.onEvent = null;
    this.phase = 'idle';
    this.world = null;
    this.settings = null;
    this.scores = [];
    this.kills = [];
    this.history = [];
    this.round = 0;
    this.roundTimer = 0;
    this.variant = 0;
  }

  /** 开始全新一局 */
  start() {
    this.settings = this.getSettings();
    const s = this.settings;
    this.scores = new Array(s.teams).fill(0);
    this.kills = new Array(s.teams).fill(0);
    this.history = [];
    this.round = 0;
    this.variant = 0;
    this._emit({ type: 'matchStart', teams: s.teams, rounds: s.rounds, seed: s.seed });
    this._nextRound();
  }

  /** 换图：保留比分与本回合编号，用新地图重打本回合 */
  restartRound() {
    if (!this.settings) return;
    this.variant++;
    this.round--;
    this._nextRound();
  }

  _nextRound() {
    const s = this.settings;
    this.round++;
    const objs = [];
    for (let i = 0; i < s.teams; i++) {
      const id = s.strategyIds[i];
      const strat = this.registry.get(id);
      if (!strat) throw new Error(`未知策略: ${id}`);
      objs.push(strat);
    }
    this.world = new World({
      teams: s.teams, strategyObjs: objs, seed: s.seed, round: this.round,
      variant: this.variant, onEvent: (ev) => this._onWorldEvent(ev),
    });
    this.phase = 'countdown';
    this.roundTimer = 0;
    this._emit({ type: 'roundStart', round: this.round, rounds: s.rounds, mapSeed: this.world.mapSeed });
  }

  step(dt) {
    if (!this.world) return;
    if (this.phase === 'roundOver' || this.phase === 'matchOver') {
      this.roundTimer -= dt;
      if (this.phase === 'roundOver' && this.roundTimer <= 0) {
        if (this.round >= this.settings.rounds) {
          this.phase = 'matchOver';
          this._emit({ type: 'matchEnd', standings: this.standings, scores: this.scores.slice(), kills: this.kills.slice(), t: this.world.battleTime });   // 带 t：HUD 战报按它记时间
        } else {
          this._nextRound();
          return;
        }
      }
    }
    this.world.step(dt);
  }

  _onWorldEvent(ev) {
    if (ev.type === 'kill' && ev.killerTeam !== null) this.kills[ev.killerTeam]++;
    if (ev.type === 'roundEnd') {
      this.phase = 'roundOver';
      this.roundTimer = 3.2;
      if (ev.winner !== null) this.scores[ev.winner]++;
      this.history.push({ round: this.round, winner: ev.winner, reason: ev.reason });
      ev = { ...ev, round: this.round, scores: this.scores.slice() };
    }
    this._emit(ev);
  }

  /** 按得分排序的排名 */
  get standings() {
    const s = this.settings;
    if (!s) return [];
    return Array.from({ length: s.teams }, (_, team) => ({ team, score: this.scores[team] ?? 0, kills: this.kills[team] ?? 0 }))
      .sort((a, b) => b.score - a.score || b.kills - a.kills);
  }

  _emit(ev) { if (this.onEvent) this.onEvent(ev); }
}
