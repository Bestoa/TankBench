// 策略 API 的 TypeScript 类型声明（与 STRATEGY_SPEC.md 第 5 节一致）。
// 在你的策略文件首行加上下面两行，编辑器就会给出补全与类型检查（运行时不需要）：
//   // @ts-check
//   /// <reference path="./strategy-api.d.ts" />

/** JSON 值：params 里的每一项都必须是这种类型 */
export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

/** 策略模块的默认导出对象 */
export interface Strategy {
  /** 唯一 id：1~32 位字母、数字、_ 或 - */
  id: string;
  /** 显示名 */
  name: string;
  /** 一句话描述（可选） */
  description?: string;
  /**
   * 可选：可调参数表（参数名 → JSON 值），即策略的"旋钮"：交战距离、对齐阈值、躲弹半径……
   * 引擎在 create 时原样传入；strategy-kit/sweep.mjs 派生变体时覆盖其中几项再评估，不用改源码。
   * 用法：create(api, params) 里 `const P = { ...默认值, ...params }`。约束：值必须是 JSON 类型，加载时会校验。
   */
  params?: Record<string, Json>;
  /** 每辆坦克、每个回合开始时调用一次；返回的大脑必须含 decide。params = 本策略的参数表（可能被训练工具覆盖过） */
  create(api: StrategyApi, params?: Record<string, Json>): Brain;
}

export interface Brain {
  /** 每个模拟步（1/60 秒）调用一次，必须同步返回命令；返回 void 等价于停车 */
  decide(obs: Obs): Cmd | void;
}

// ------------------------------------------------------------------ obs
export interface Obs {
  /** 本回合开打后的秒数（倒计时期间不调用 decide） */
  time: number;
  /** 步长，固定 1/60 */
  dt: number;
  self: TankState;
  arena: { w: number; h: number };
  /** 仍存活的阵营数（含自己） */
  aliveTeams: number;
  /** 只读！行主序，长度 w*h，索引 y*w+x；0 空 1 砖 2 钢 */
  walls: Uint8Array;
  /** 查墙：接受浮点坐标，越界返回 2 */
  wallAt(x: number, y: number): 0 | 1 | 2;
  /** 13 格内且视线无遮挡的敌人 */
  enemies: EnemyInfo[];
  /** 同队坦克（当前每方 1 辆，通常为空） */
  allies: EnemyInfo[];
  /** 13 格内的敌方炮弹（不需要视线） */
  bullets: BulletInfo[];
  /** 24 格内其他阵营最近 2.5 秒的开火 */
  sounds: SoundInfo[];
  /** 上次被击中的信息 */
  lastHit: { byTeam: number; time: number; angle: number } | null;
}

export interface TankState {
  id: number;
  team: number;
  /** 车体中心坐标（格） */
  x: number;
  y: number;
  /** 车体朝向（弧度，绝对） */
  heading: number;
  /** 炮塔朝向（弧度，绝对） */
  turret: number;
  /** 沿车体的有符号速度（格/秒） */
  speed: number;
  vx: number;
  vy: number;
  /** 上一帧被墙阻挡的程度 0~1（>0.5 基本就是顶着墙） */
  blocked: number;
  hp: number;
  maxHp: number;
  /** 剩余开火冷却秒数，0 = 可开火 */
  cooldown: number;
}

export interface EnemyInfo {
  id: number;
  team: number;
  /** 带噪声的位置（±0.12 格） */
  x: number;
  y: number;
  vx: number;
  vy: number;
  heading: number;
  turret: number;
  hp: number;
  /** 到我的直线距离（格，按真实位置计算） */
  dist: number;
  /** 从我指向敌人的绝对角（按真实位置计算） */
  angle: number;
  /** 敌人相对我车头的角（正=车头顺时针方向） */
  relAngle: number;
}

export interface BulletInfo {
  x: number;
  y: number;
  vx: number;
  vy: number;
  team: number;
  dist: number;
  angle: number;
}

export interface SoundInfo {
  /** 从我指向开火点的绝对角 */
  angle: number;
  /** 开火那一刻的距离（格） */
  dist: number;
  /** 开火时刻的 obs.time */
  t: number;
}

// ------------------------------------------------------------------ cmd
export interface Cmd {
  /** -1~1，正前进负倒车；缺省 0；越界会被夹住 */
  throttle?: number;
  /** -1~1，正=顺时针；缺省 0 */
  turn?: number;
  /** 炮塔目标绝对角度（弧度）；null/缺省=不动；非有限数会被报告为错误（引擎按不动处理） */
  aim?: number | null;
  /** 为 true 且冷却为 0 时开火 */
  fire?: boolean;
  /** 仅用于界面显示 */
  debug?: { target?: Point; moveTo?: Point; label?: string } | null;
}

// ------------------------------------------------------------------ api 返回类型
export interface Point { x: number; y: number; }
export interface MoveCmd { turn: number; throttle: number; }
export interface NavCmd extends MoveCmd { arrived: boolean; target: Point | null; }
export interface RoamCmd extends NavCmd { aim?: number; fire?: boolean; label?: string; }
export interface Threat { bullet: BulletInfo; t: number; miss: number; fleeAngle: number; }
export interface RaycastResult { dist: number; hit: 'wall' | 'none'; type: 0 | 1 | 2; }

export interface Rng {
  /** [a, b) 均匀随机浮点，默认 [0, 1) */
  float(a?: number, b?: number): number;
  /** [a, b] 闭区间随机整数 */
  int(a: number, b: number): number;
  pick<T>(arr: T[]): T;
  /** 以概率 p 返回 true */
  chance(p: number): boolean;
  /** 随机返回 1 或 -1 */
  sign(): 1 | -1;
}

export interface Config {
  maxHp: number; damage: number;
  maxSpeed: number; reverseSpeed: number; accel: number;
  turnRate: number; turretRate: number; fireCooldown: number; tankHalfSize: number;
  bulletSpeed: number; bulletLife: number;
  sensorRange: number; sensorNoise: number; soundRange: number;
  roundTimeLimit: number;
}

export interface StrategyApi {
  readonly team: number;
  readonly id: number;
  readonly arena: { w: number; h: number };
  readonly config: Config;
  readonly rng: Rng;
  /** 往战报面板打印一行 */
  log(msg: string): void;

  // 查询
  wallAt(x: number, y: number): 0 | 1 | 2;
  hasLineOfSight(x0: number, y0: number, x1: number, y1: number): boolean;
  /** 厚射线：中心 + 左右各 halfWidth 三条平行射线取最近命中 */
  raycast(x: number, y: number, angle: number, maxDist: number, halfWidth?: number): RaycastResult;
  /** A* 寻路，返回格中心路点；不可达 null；同格 [] */
  findPath(sx: number, sy: number, tx: number, ty: number): Point[] | null;

  // 数学
  /** 从 self 指向目标的方向角（弧度，世界坐标，x 向右 y 向下）。目标可写成 (x, y) 或任何带 x/y 的对象（如敌人、目标点） */
  angleTo(self: TankState, x: number, y: number): number;
  angleTo(self: TankState, target: { x: number; y: number }): number;
  /** 从 from 转到 to 的最短有符号角，范围 (-π, π] */
  angleDiff(from: number, to: number): number;
  /** 射击提前量：应瞄准的绝对角 */
  leadAngle(sx: number, sy: number, tx: number, ty: number, tvx: number, tvy: number): number;

  // 躲避
  threats(self: TankState, bullets: BulletInfo[], radius?: number, horizon?: number): Threat[];
  dodge(self: TankState, bullets: BulletInfo[], opts?: { radius?: number; horizon?: number }): MoveCmd | null;

  // 转向与导航
  steerTo(self: TankState, angle: number, throttle?: number, opts?: { dist?: number; lookahead?: number }): MoveCmd;
  navigate(self: TankState, x: number, y: number, opts?: { arrive?: number; timeout?: number; reset?: boolean }): NavCmd;
  stopNavigate(): void;

  // 选点
  pickRoamPoint(self: TankState, opts?: { minD?: number; maxD?: number }): Point;
  coverFrom(self: TankState, fromX: number, fromY: number, maxR?: number): Point | null;
  defensiveSpot(self: TankState, maxR?: number, exclude?: Set<string> | null): Point | null;
  evadePoint(self: TankState, awayAngle: number, distance?: number): Point;

  // 综合巡逻
  roam(self: TankState, obs: Obs, opts?: {
    memory?: number; minD?: number; maxD?: number; listen?: boolean;
    breakWalls?: boolean; throttle?: number; timeout?: number;
  }): RoamCmd;
}
