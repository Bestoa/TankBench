// 全局可调参数：游戏规则、传感器、地图生成、队伍配色
export const STEP = 1 / 60; // 固定模拟步长（秒）

export const CONFIG = {
  tank: {
    radius: 0.4,        // 碰撞半径（格）
    maxHp: 100,
    maxSpeed: 3.4,      // 前进最大速度（格/秒）
    reverseSpeed: 2.2,  // 倒车最大速度
    accel: 10,          // 加速度（格/秒²）
    turnRate: 2.8,      // 车体转速（弧度/秒）
    turretRate: 3.8,    // 炮塔转速（弧度/秒）
    fireCooldown: 0.8,  // 开火冷却（秒）
    damage: 22,         // 单发伤害
  },
  bullet: { speed: 14, life: 1.6, radius: 0.1 },
  sensor: { range: 13, noise: 0.12 }, // 感知半径（格）、目标位置噪声（格）
  round: { timeLimit: 180, countdown: 1.6 }, // 回合时限、开场倒计时
  // 锁圈：以场地中心为圆心。hold 秒内保持全场大小，之后每 stepEvery 秒收缩一步（在 ramp 秒内平滑收完），
  // 共 steps 步收到 minR。圈外每秒掉 dps 血。目的：逼双方交战——不交战靠躲满全场保血量赢不了（超时判胜另有参与度惩罚）
  zone: { enabled: true, hold: 40, stepEvery: 10, ramp: 3, steps: 12, minR: 5, dps: 6 },
  map: { brickDensity: 0.17, steelDensity: 0.05, brickHp: 2, steelLines: 3 },
  teams: ['红队', '蓝队', '绿队', '黄队', '紫队', '青队', '橙队', '粉队'],
  colors: [
    [1.0, 0.34, 0.34],
    [0.30, 0.62, 1.0],
    [0.26, 0.84, 0.48],
    [1.0, 0.82, 0.36],
    [0.72, 0.42, 1.0],
    [0.22, 0.84, 0.78],
    [1.0, 0.56, 0.26],
    [1.0, 0.45, 0.72],
  ],
};

// 找不到用户策略时的兜底：规范附带的示例机器人
export const DEFAULT_STRATEGY_ID = 'example';
