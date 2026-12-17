# TankBench · 坦克策略基准 —— 策略开发规范（Strategy Specification v2）

> **读者**：要为这个游戏编写策略的人或 AI。**你只需要这一份文档**，不需要也不应该阅读游戏框架代码。
> 文档里的 TypeScript 声明与 Demo 代码可直接复制运行；所有 API 都有签名、参数、返回值、语义和示例。
> 写完后用第 10 节的一条命令即可验证。

---

## 目录

0. [怎么用这份文档](#0-怎么用这份文档)
1. [目标](#1-目标)
2. [世界模型](#2-世界模型)
3. [坐标系与单位](#3-坐标系与单位)
4. [模块契约](#4-模块契约)
5. [API 参考](#5-api-参考)
6. [行为配方：目标 → API](#6-行为配方目标--api)
7. [Demo A：进攻型「突袭者」](#7-demo-a进攻型突袭者)
8. [Demo B：防守型「守望者」](#8-demo-b防守型守望者)
9. [中性示例（基线）](#9-中性示例基线)
10. [加载与验证](#10-加载与验证)
11. [检查清单与常见坑](#11-检查清单与常见坑)
12. [常量表](#12-常量表)

---

## 0. 怎么用这份文档

你在 `strategy-kit/` 目录里工作，**只需要这个目录**（本规范 + `STRATEGY_STANDARD.md` + `check.mjs`），不需要也不应该阅读游戏源码。

1. 读第 1~3 节，理解你要达成什么、世界怎么运转、坐标和角度怎么定义（**10 分钟**）。
2. 读第 4 节，知道文件长什么样、什么不能做。
3. 第 5 节是 API 参考——写代码时随时查阅；第 6 节把"我想让它做 X"映射到具体 API。
4. 新建文件：`node strategy-kit/new.mjs <id> "<显示名>"`（或复制 `template.js`），对照第 7、8 节的两个完整 Demo（一攻一守）决定你的结构，复制其一改起。
5. 验证：`node strategy-kit/check.mjs <文件>` 按 `STRATEGY_STANDARD.md` 逐级判定（合规 → 可用 → 良好 → 优秀）；`--quick` 冒烟、`--seed` 换地图、`--install` 达标后安装进游戏。训练时可用 `--vs a,b` 指定对手、`rank.mjs --round-robin` 和自己的历史版本对打（TRAINING.md 2c 节）——等级只认标准检查。对照第 11 节检查清单。

**产出物**：一个 `.js` 文件（ES Module 默认导出），零 `import`，只用本文档列出的 `obs` 字段与 `api` 方法。官方 Demo 与示例的全文也已嵌入本文（第 7~9 节），可对照阅读。

---

## 1. 目标

### 1.1 你要赢什么

- 一场比赛 = N 回合（默认 5）。每回合在一张新的随机对称地图上重新开始，所有坦克满血。
- **回合胜利**：场上只剩你一方存活 → 你胜。180 秒内未分胜负 → 比较各方**存活坦克的剩余血量比例**（Σhp / ΣmaxHp）× **参与度系数**，高者胜，完全相同则平局。参与度系数看本回合命中坦克的次数：0 次 ×0.6、1 次 ×0.8、≥ 2 次 ×1——**躲满 180 秒保血量赢不了**，想靠超时判胜至少得打中两发。回合胜者 +1 分。
- **锁圈**：以场地中心为圆心。开局 40 秒内是全场大小，之后**每 10 秒收一步**（在 3 秒内平滑收完），共 12 步收到半径 5 格（160 秒时收完，最后 20 秒是最小圈）。**圈外每秒掉 6 血**，掉到 0 算被锁圈淘汰（不记功于任何队伍）。`obs.zone` 给当前半径 `r`、正在/下一步的 `nextT`/`nextR`；`self.inZone` 告诉你是否在圈外掉血。**用 `api.zoneAvoid` 一行搞定规避**：圈外立刻回圈、靠边且快收缩时提前挪进去；`api.roam` / `defensiveSpot` / `coverFrom` 已自动避开圈外。页面「锁圈」开关 / URL `?zone=0` 可关闭（kit 工具默认开启，标准测试含锁圈）。
- **比赛胜利**：总分最高者夺冠（并列则并列）。
- 所以一个策略的目标函数是：**多赢回合** = (a) 消灭对手；(b) 消灭不了时，自己剩的血比对手多。

### 1.2 把目标拆成四件事

| 子目标 | 含义 | 主要手段 |
| --- | --- | --- |
| **生存** | 不被打中 | 躲弹（`api.dodge`）、不断移动、找掩体（`api.coverFrom`）、别贴墙卡住 |
| **命中** | 打中对手 | 预判（`api.leadAngle`）+ 对齐再开火（`api.angleDiff`）+ 控制交战距离 |
| **发现** | 找到对手 | 视野内直接看；看不见时用枪声方向（`obs.sounds`）与探索巡逻（`api.roam`） |
| **残局** | 开局不止两方、现在只剩两方时结束战斗 | `obs.aliveTeams <= 2 && 开局阵营数 > 2` 时更激进地追击（`api.roam` 加大 `memory`、`breakWalls`）。注意 1v1 里 `aliveTeams` 恒为 2，**不是**残局——开局阵营数在第一次 `decide` 时记下 |

### 1.3 什么叫"合格"——有正式标准

"好"不由肉眼判断，由同目录的 **`STRATEGY_STANDARD.md`** 定义、由 `check.mjs` 一条命令判定（可复现：固定对手、固定地图种子、每个对手 20 场 × 3 回合）：

```bash
node strategy-kit/check.mjs <你的文件>            # ✔/✘ 逐级给出：合规 → 可用 → 良好 → 优秀
```

- **可用**：不明显弱于最小示例（对它胜 ≥ 35%），零异常，超时回合 ≤ 30%；
- **良好**：明显强于基线（对示例 ≥ 55%）且对两个官方 Demo 各 ≥ 45%；
- **优秀**：对官方三者各 ≥ 60%。

官方三者的实测位置（标准 / holdout 种子各 40 场；`api.angleTo` 与残局条件修复后）：进攻 Demo 对示例 85% / 78%、对防守 72% / 70%，处在「可用」上沿；防守 Demo 对示例 50% / 52%（1v1 里它现在真的会固守）；示例自身即为基线——**是起点不是终点**。详细指标与输出解读见 `STRATEGY_STANDARD.md`。

## 2. 世界模型

### 2.1 时间与执行顺序

- 模拟以固定 **60 Hz** 步进（`dt = 1/60 ≈ 0.01667 s`）。你的 `decide(obs)` **每步调用一次**，必须同步返回。
- 一回合开始有 1.6 秒倒计时，期间**不调用** `decide`，所有坦克静止、车头朝向地图中心。
- 每一步引擎按此顺序处理（你可以据此推理因果）：
  0. 更新锁圈半径；圈外的坦克掉血（掉到 0 立即被淘汰，本步不再决策）；
  1. 为每辆存活坦克构造 `obs` 并调用其 `decide`（**所有坦克先决策**）；
  2. 执行移动：转向 → 变速 → 位移 + 墙碰撞 → 计算 `blocked` → 炮塔转向 → 冷却减 `dt` → 若 `fire && cooldown <= 0` 则发射炮弹；
  3. 坦克互相推开重叠；
  4. 炮弹前进、撞墙/撞坦克结算；
  5. 判断回合是否结束。
- 因此 `obs.bullets` 里的炮弹位置是**本步移动前**的位置，你返回的命令在**本步**生效。

### 2.2 地图

- 网格地图 `w × h`：2 方 32×32，每多 1 方 +2（4 方 36×36，8 方 44×44）。格子 `(i, j)` 占据 `[i, i+1) × [j, j+1)`。
- 每格三种状态：`0` 空、`1` **砖**（可摧毁，需 2 发）、`2` **钢**（不可摧毁）。外圈全是钢。
- 任何非空格都**挡炮弹、挡视线、挡坦克**。砖被打碎后 `obs.walls` / `api.wallAt` 立即变为 0。
- 地图四向镜像对称（左上象限随机撒 17% 砖、5% 钢，再镜像到四个象限；另有 3 段 2~4 格的短钢墙作掩体）。出生点在半径 `w/2 − 4` 的圆环上等角分布，周围 5×5 清空；每个出生点都保证与地图中心连通（不连通就凿一条 L 形走廊），所以各方之间一定有只穿空格的路。开局时车头朝向地图中心。

### 2.3 坦克（精确公式）

| 项目 | 规则 |
| --- | --- |
| 生命 | `maxHp = 100`，每发命中 `-22` |
| 转向 | `heading += turn × turnRate × dt`，`turnRate = 2.8 rad/s`（掉头 180° 约需 1.1 s） |
| 速度 | 目标速度 `v* = throttle × (throttle ≥ 0 ? maxSpeed : reverseSpeed)`，`maxSpeed = 3.4`，`reverseSpeed = 2.2`；每步 `speed` 向 `v*` 最多逼近 `accel × dt`，`accel = 10`（满速起步约 0.34 s） |
| 位移 | `x += cos(heading) × speed × dt`，`y += sin(heading) × speed × dt`；**不能横移** |
| 碰撞 | 车体是边长 0.8 的正方形（半宽 `tankHalfSize = 0.4`），进不了任何非空格；被挡时 `blocked ∈ [0,1]` = 被吃掉的位移比例。坦克之间按半径 0.4 的圆互相推开（圆心距 < 0.8 时各让一半），不会重叠 |
| 炮塔 | `turret` 每步向 `aim` 最多转 `turretRate × dt`，`turretRate = 3.8 rad/s`，走最短方向 |
| 开火 | `fire: true` 且 `cooldown <= 0` → 炮弹从炮塔方向前方 0.72 格处以 14 格/s 射出，`cooldown = 0.8 s`。炮口在墙里也**照样发射**（冷却照常）：炮弹下一步就撞上那堵墙——砖会被贴脸打碎，钢只冒火花 |

### 2.4 炮弹

- 速度 14 格/s，寿命 1.6 s（射程约 22 格），半径 0.1。
- 命中非本方坦克（距离 < 0.5）造成 22 伤害并消失；**同方炮弹互相穿过**（无友军伤害）。
- 打到砖：砖耐久 −1（2 发碎），炮弹消失。打到钢：炮弹消失。贴墙开火的炮弹在墙格里出生，下一步即撞墙（等于贴脸拆墙）。
- 炮弹打中谁只看位置（距离 < 0.5），和炮口是否被墙挡住无关；**不存在"炮口被墙挡住所以打不出去"**。

### 2.5 感知（你能知道什么）

| 信息 | 范围 | 说明 |
| --- | --- | --- |
| 敌人 | 13 格内 **且** 视线无遮挡 | `x/y` 带 ±0.12 格均匀噪声；`dist`/`angle` 按真实位置计算 |
| 敌方炮弹 | 13 格内 | 不需要视线 |
| 枪声 | 24 格内 | 只有方向 `angle`、开火时距离 `dist`、时刻 `t`；保留 2.5 秒 |
| 自己 | 全部 | 含 `blocked`、`cooldown`、`hp` |
| 存活阵营数 | 全局 | `aliveTeams` |
| 锁圈 | 全局 | `zone: { x, y, r, ramping, nextT, nextR, hold, stepEvery, steps, minR, dps, active }`，`r` 当前半径、`nextR` 正在/下一步收完后的半径 |
| 自己是否在圈内 | 全局 | `self.inZone`（false = 圈外掉血中） |

视线 = 从我的中心到目标中心的线段不穿过任何非空格（采样步长 0.2）。

### 2.6 回合流程

倒计时 1.6 s → 战斗（≤ 180 s，锁圈从 40 s 起每 10 s 收一步，160 s 收到半径 5 格）→ 结算 → 3.2 秒后下一回合（新建地图、重新 `create`）。

---

## 3. 坐标系与单位

```
 (0,0) ────── x → (w,0)
   │  ┌───┬───┬───┐
   │  │ i,j│i+1│   │     格子 (i,j) = [i,i+1) × [j,j+1)
   │  ├───┼───┼───┤     格中心 = (i+0.5, j+0.5)
   y  │    │   │   │     坦克坐标 = 车体中心
   ↓  └───┴───┴───┘
(w,h)                      角度 0 → 右(+x)；π/2 → 下(+y)；正值顺时针
```

- 长度：**格**。时间：**秒**。角度：**弧度**，绝对值（不相对于车体）。
- `api.angleDiff(a, b)`：从 `a` 转到 `b` 的最短有符号角，范围 `(-π, π]`；`|angleDiff(turret, aim)| < ε` 用来判断"炮塔对准了"。
- 例子：我在 `(10.5, 10.5)` 车头朝右（`heading = 0`），敌人在 `(10.5, 15.5)`（正下方）。则 `api.angleTo(self, en.x, en.y) = π/2`，`en.relAngle = +π/2`（敌人在我车头顺时针 90°）。

---

## 4. 模块契约

### 4.1 文件格式

```js
export default {
  id: 'mybot',              // 必填，唯一，/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/
  name: '我的机器人',         // 必填，非空
  description: '一句话',      // 可选
  params: { orbitDist: 5 },  // 可选：可调参数表（见 4.4），值必须是 JSON 类型
  create(api, params) {      // 必填；每辆坦克每回合调用一次；params = 上面的参数表（可能被 sweep.mjs 覆盖过）
    const P = { orbitDist: 5, ...params };   // 默认值 ∪ 传入值
    // 你的记忆放这里（闭包变量）
    return {
      decide(obs) {          // 必填；每步调用
        return { throttle, turn, aim, fire, debug };
      },
    };
  },
};
```

### 4.2 生命周期

加载文件 → 校验（用假 `api` 调一次 `create(api, params)`，只看返回结构）→ 每回合对每辆坦克 `create(api, params)` 一次 → 存活期间每步 `decide(obs)` → 回合结束丢弃。

### 4.3 禁止与容错

| 禁止 | 原因 |
| --- | --- |
| `import` 任何东西 | 文件由页面直接动态加载，相对路径不存在；你需要的都在 `api` 里 |
| `setTimeout` / `Promise` / `async` | `decide` 必须同步返回 |
| DOM、`fetch`、`localStorage`、`console` | 策略运行在沙盒逻辑层；输出用 `api.log` |
| `Math.random` | 破坏可复现性；用 `api.rng` |
| 修改 `obs` 的数组 / 全局变量 | 影响其它策略 |
| 一步内超过 2 次寻路（`findPath`/`navigate`/`roam`） | 性能预算（每次 0.1~1 ms） |

容错规则：
- `decide` 抛异常 → 本步停车，战报记录一条"策略异常"；**累计 60 次后该坦克本回合不再决策**。
- `throttle`/`turn` 越界被夹到 `[-1,1]`；缺省字段按 0 / false / null。
- **`NaN` / `Infinity` 不会被静默吞掉**：引擎按 0 处理（`aim` 按不动），同时在战报记一条"cmd 含非有限数"的**错误**；`api.*` 收到非有限数参数、`api.rng` 区间写反同样报错。`check.mjs` / `run.mjs` 把它们算作必须修复的错误（分数 0）。每车每 3 秒最多记一条。常见来源：`undefined` 变量、除以 0、角度算错。
- 返回 `undefined`/`null` 等价于 `{ throttle: 0, turn: 0, aim: null, fire: false }`。

### 4.4 可调参数 `params`（可选，强烈建议）

把策略的"旋钮"——理想交战距离、开火对齐阈值、躲弹半径、环绕周期……——放进模块的 `params` 字段，而不是写死在 `create` 里；`create(api, params)` 用 `{ ...默认值, ...params }` 合并后使用。好处：

- `node strategy-kit/sweep.mjs <文件> --variants '{"近战":{"orbitDist":3},"远战":{"orbitDist":7}}'` 可以**不改源码、并行**评估几十组参数（同一组地图种子，差异只来自参数），按 score 排名输出（见 TRAINING.md 第 2 节）。
- `check.mjs --json` 与 `record.mjs` 的日志 `meta` 会带上本局实际用的参数，复现时不会忘记当时调到了什么。
- 加载时会校验：`params` 必须是对象，值必须是 JSON 类型（数字 / 字符串 / 布尔 / null / 数组 / 普通对象），不能含函数、`undefined`、`NaN`。

不写 `params` 的策略完全合法；写了但 `create` 不用传入值的 `params` 也合法，只是扫描工具对它无效。`api.config` 是引擎常量（速度、冷却、感知半径），只读，与 `params` 无关。

---

## 5. API 参考

### 5.1 TypeScript 声明（完整）

下面是**完整的 TypeScript 声明**（即 `strategy-api.d.ts` 的全文，与第 5.2~5.5 节一致）——**不需要再去别处找这个文件**，API 以本节为准。人类在编辑器里想要补全时，可把声明存成 `strategy-api.d.ts` 放在策略文件旁并加 `/// <reference path="./strategy-api.d.ts" />`（AI 不需要）：

```ts
// ── strategies/strategy-api.d.ts ──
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
  /**
   * 锁圈（圆心 = 场地中心）。hold 秒内保持全场大小，之后每 stepEvery 秒收一步（ramping=true 表示正在收），
   * 共 steps 步收到 minR；nextT/nextR = 正在收的或下一步的开始时刻与收完后的半径（收完为 null/minR）。圈外每秒掉 dps 血。
   * active=false 表示本局未启用
   */
  zone: { x: number; y: number; r: number; ramping: boolean; nextT: number | null; nextR: number; hold: number; stepEvery: number; steps: number; minR: number; dps: number; active: boolean } | null;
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
  /** 是否在锁圈内（false = 圈外，每秒掉 config.zone.dps 血） */
  inZone: boolean;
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
export interface NavCmd extends MoveCmd {
  arrived: boolean;
  /** 超时或无路可走导致的"到达"：目标没真正抵达（走不通）。调用方可据此拉黑该目标 */
  timedOut?: boolean;
  /** 目标不可达（没有路且不能直线走到）——立刻返回 arrived，不会对着墙磨到超时 */
  unreachable?: boolean;
  target: Point | null;
}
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
  zone: { hold: number; stepEvery: number; ramp: number; steps: number; minR: number; dps: number };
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
  /**
   * 锁圈规避（每帧与 navigate/roam 只能调一个）。圈外 → 立即回圈（label '进圈'）；
   * 圈内但靠边、下一步会出圈（lead 秒内）或正在收缩 → 提前挪进圈（label '靠圈内'）。安全时返回 null。
   * 目标点会缓存到锁圈再收一步；落进被砖墙围死的口袋时自动换可达点（每 0.5 秒最多 3 次寻路）。
   */
  zoneAvoid(self: TankState, obs: Obs, opts?: { margin?: number; lead?: number }): NavCmd | null;
  /** (x, y) 是否在锁圈安全半径内（默认留 margin 格余量，按下一步收缩后的半径算）；锁圈未启用时恒为 true */
  inZone(x: number, y: number, margin?: number): boolean;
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
    /** 循声迟滞：当前声源至少追这么多秒才换新声源（默认 1.5） */
    heardHold?: number;
    /** 巡逻点到达半径（默认 0.9） */
    arrive?: number;
  }): RoamCmd;
}
```

### 5.2 `obs` 逐字段

| 字段 | 类型 | 单位/范围 | 说明 |
| --- | --- | --- | --- |
| `time` | number | s | 本回合开打后的时间；每回合从 0 开始 |
| `dt` | number | s | 恒为 1/60 |
| `self` | `TankState` | | 见下表 |
| `arena` | `{w,h}` | 格 | 地图尺寸 |
| `aliveTeams` | number | 2~8 | 含自己。`<= 2` 即残局 |
| `walls` | `Uint8Array` | 长度 `w*h` | **只读**，`walls[y*w + x]`；实时更新 |
| `wallAt(x,y)` | `0|1|2` | | 浮点坐标可用；越界 → 2 |
| `enemies` | `EnemyInfo[]` | | 顺序不保证，可能为空 |
| `allies` | `EnemyInfo[]` | | 当前每方 1 辆，恒为空 |
| `bullets` | `BulletInfo[]` | | **仅敌方** |
| `sounds` | `SoundInfo[]` | | 仅其他阵营；按时间递增 |
| `lastHit` | object\|null | | `angle` 是那发炮弹的飞行方向，射手大致在 `angle + π` 方向 |

`TankState`：

| 字段 | 说明 |
| --- | --- |
| `x, y` | 车体中心（格） |
| `heading` | 车体朝向（弧度） |
| `turret` | 炮塔朝向（弧度） |
| `speed` | 沿车体的有符号速度；`vx, vy` 世界坐标速度 |
| `blocked` | 上一帧位移被墙吃掉的比例 0~1 |
| `hp`, `maxHp` | |
| `cooldown` | 剩余冷却秒数，0 = 可开火 |

`EnemyInfo`：`id, team, x, y(带噪声), vx, vy, heading, turret, hp, dist(精确), angle(精确,从我指向敌人), relAngle(相对车头)`。
`BulletInfo`：`x, y, vx, vy, team, dist, angle(飞行方向)`。
`SoundInfo`：`angle(从我指向开火点), dist(开火时距离), t(开火时刻)`。

### 5.3 `cmd` 逐字段

| 字段 | 类型 | 缺省 | 说明 |
| --- | --- | --- | --- |
| `throttle` | number | 0 | `[-1,1]`，正前进负倒车 |
| `turn` | number | 0 | `[-1,1]`，正=顺时针 |
| `aim` | number\|null | null | 炮塔目标**绝对**角度；每步最多转 `turretRate×dt ≈ 0.063 rad` |
| `fire` | boolean | false | 为 true 且 `cooldown <= 0` 时开火 |
| `debug` | object\|null | null | `{ target, moveTo, label }` 仅界面显示；`label` 显示在坦克标签上。**躲弹分支的 `label` 请含"躲"字**（如 `躲避`）：死亡报告（RECORDING.md）靠它统计你对炮弹的反应 |

### 5.4 `api` 属性

| 名称 | 类型 | 说明 |
| --- | --- | --- |
| `api.team` | number | 阵营编号 0~7 |
| `api.id` | number | 坦克 id |
| `api.arena` | `{w,h}` | |
| `api.config` | `Config` | 只读常量（第 12 节） |
| `api.rng` | `Rng` | `float(a?,b?)` `[a,b)`；`int(a,b)` 闭区间；`pick(arr)`；`chance(p)`；`sign()` → ±1。每回合重置为同一种子，可复现 |
| `api.log(msg)` | | 调试打点：每条截断到 80 字符。页面里逐条显示在左栏战报（最多保留 80 条）；headless 下 `node strategy-kit/run.mjs` 会按时间打印（连续相同的消息合并成 ×n），`record.mjs` 记入日志的 `event.log`，死亡报告（`analyze.mjs`）会把阵亡前的打点列出来。**在关键分支打点**（看到敌人 / 躲弹 / 开火 / 卡住…），别每帧无条件打 |

### 5.5 `api` 方法

每张卡片：签名 → 参数 → 返回 → 语义 → 示例 → 注意。

---

#### `api.wallAt(x, y) → 0 | 1 | 2`
查询格子状态，`x, y` 浮点会向下取整；越界返回 `2`。
```js
if (api.wallAt(12, 7) === 1) { /* (12,7) 是砖，可以打穿 */ }
```

---

#### `api.hasLineOfSight(x0, y0, x1, y1) → boolean`
线段 `(x0,y0)→(x1,y1)` 是否不穿过任何非空格（采样步长 0.2）。用于判断"能不能看到/打到"。
```js
const canShoot = api.hasLineOfSight(self.x, self.y, en.x, en.y);
```
注意：`obs.enemies` 里的敌人已经保证有视线；本方法主要用于评估**其它点**。

---

#### `api.raycast(x, y, angle, maxDist, halfWidth = 0.3) → { dist, hit, type }`
**厚射线**：从 `(x,y)` 沿 `angle` 发射三条平行射线（中心及垂直方向左右各 `halfWidth`），取最近命中。
- 返回 `dist ≤ maxDist`（步长 0.08，精度 ±0.08）；没命中时 `dist === maxDist, hit: 'none'`。
- 起点在墙里的那条射线被忽略。
- `type`：`1` 砖 `2` 钢。
```js
const r = api.raycast(self.x, self.y, self.heading, 3, 0.38);  // 0.38 ≈ 车半宽，判断"车能不能过去"
if (r.hit === 'wall' && r.dist < 1.2) { /* 前方 1.2 格内有墙 */ }
```

---

#### `api.findPath(sx, sy, tx, ty) → Point[] | null`
A* 寻路（砖和钢都是障碍，4 邻接）。
- 返回**不含起点格**的格中心路点 `[{x,y},…]`；若终点格可达，最后一个点替换为精确的 `(tx,ty)`。
- 起点格 == 终点格 → `[]`；终点不可达或被墙占 → `null`（若终点格是墙，会自动换到附近 ≤3 格的空格再寻路）。
- 代价：0.1~1 ms，不要每步多次调用。
```js
const path = api.findPath(self.x, self.y, 30.5, 30.5);
if (path) api.navigate(self, path[Math.min(3, path.length - 1)].x, path[3].y);
```

---

#### `api.angleTo(self, x, y) → number` / `api.angleTo(self, target) → number`
从我指向目标的绝对角：`atan2(y - self.y, x - self.x)`。目标可以写成两个数 `angleTo(self, en.x, en.y)`，也可以直接传任何带 `x/y` 的对象：`angleTo(self, en)`、`angleTo(self, mem.lastSeen)`——两种写法等价。

#### `api.angleDiff(from, to) → number`
从 `from` 转到 `to` 的最短有符号角 `(-π, π]`。
```js
Math.abs(api.angleDiff(self.turret, aim)) < 0.1   // 炮塔误差小于 0.1 弧度
```

#### `api.leadAngle(sx, sy, tx, ty, tvx, tvy) → number`
射击提前量。给定射手位置与目标**当前**位置/速度，按炮弹速度 14 迭代 4 次求拦截点，返回应瞄准的绝对角。
```js
const aim = api.leadAngle(self.x, self.y, en.x, en.y, en.vx, en.vy);
```
注意：假设目标匀速直线；目标在绕圈时会有误差，可用更小的对齐阈值+持续开火弥补。

---

#### `api.threats(self, bullets, radius = 0.85, horizon = 0.7) → Threat[]`
在 `bullets` 中找出 `horizon` 秒内会从你身旁 `radius` 格内经过的炮弹，按 `t` 升序。
`Threat = { bullet, t, miss, fleeAngle }`：
- `t`：距最近点还有几秒（夹在 `[0, horizon]`）；
- `miss`：最近距离（格）；
- `fleeAngle`：垂直于弹道、指向远离弹道一侧的绝对角。
```js
const th = api.threats(self, obs.bullets);
if (th.length && th[0].t < 0.4 && th[0].miss < 0.5) { /* 紧急 */ }
```

#### `api.dodge(self, bullets, { radius = 0.9, horizon = 0.75 } = {}) → MoveCmd | null`
对最紧急的威胁做侧闪（沿 `fleeAngle` 用 `api.steerTo` 行驶；该侧有墙则闪向另一侧）。无威胁 → `null`。
```js
const d = api.dodge(self, obs.bullets);
if (d) return { ...d, aim: self.turret, fire: false, debug: { label: '躲避' } };
```
注意：返回的 `throttle` 可能为负（倒车闪避）。

---

#### `api.steerTo(self, angle, throttle = 1, { dist, lookahead = 2.4 } = {}) → MoveCmd`
**缺口跟随转向器**。在 `angle` 周围采样 12 个候选朝向（0, ±0.3, ±0.6, ±0.95, ±1.35, ±1.8, π 弧度），用厚射线（半宽 0.38）评估每个朝向的通行净空，选"净空 − 偏离×0.3 + 迟滞"最大者，然后：
- 大角度（> 126°）先原地转（`throttle = 0`，车体转 180° 只要 1.1 秒）；74°~126° 边转边蠕行（`throttle ≤ 0.15`）；
- 净空小则减速，净空 < 0.45 格则倒车；
- `self.blocked > 0.5`（顶着墙）且还需转向 → 原地转，不往墙上蹭；
- `opts.dist`：**你此刻想去的那个点**到自己的距离。离目标越近越减速（`throttle ≤ (dist − 0.3) / 2.2`），否则满速时转弯半径 ≈ 1.2 格，目标就在 1~2 格内会永远绕着它转圈；
- 候选朝向有"承诺"：上一帧选的方向只要还空着（净空 > 1 格）且与当前目标方向相差 < 75°，就继续用，不会因为子格级位移在两个同样空旷的方向间逐帧切换（那会原地打转）。
- **不再"倒车逼近身后目标"**：倒车与前进会逐帧切换导致前后抽动，改成原地转身。撞墙脱困由 `navigate` 的卡死倒车负责。接倒车逼近，比原地掉头更快。不传则视为无穷远（永远不掉头成倒车）。
```js
// 环绕敌人：车体朝向垂直于敌人方向
const orbit = api.angleTo(self, en) + side * Math.PI / 2;
const m = api.steerTo(self, orbit, 0.9);
// 背向敌人拉开；目标在身后时先原地转身再走
const back = api.steerTo(self, api.angleTo(en, self), 1, { dist: en.dist });
```
注意：它**不寻路**，只看前方 2.4 格；要绕过远处障碍请用 `navigate`。

---

#### `api.navigate(self, x, y, { arrive = 0.55, timeout = 10, reset = false } = {}) → NavCmd`
**A* 导航**。想去某点就**每步调用**它并直接使用返回值。
- 目标点变化 > 0.6 格则自动切换目标并重新规划；`reset: true` 强制重规划。落进墙里的目标会先被吸附到最近的空格中心。
- 若目标直视可达（带宽 0.38 的走廊畅通）→ 直行；否则沿寻路路点走，约每 1~1.5 秒重规划一次，被挡住时立即重规划。拐角不切内角：去下一个路点的走廊通了才切换路点。
- 卡死检测（顶着墙、或原地不动持续 > 1 s）→ 自动倒车 0.7 秒并朝空的一侧打方向。
- 返回 `{ turn, throttle, arrived, timedOut, unreachable, target }`。`arrived === true` 的四种情况：进入 `arrive` 半径；超过 `timeout` 秒仍没到（`timedOut: true`，`target` 为没走到的目标）；目标不可达（`unreachable: true`，立刻返回，不会对着墙磨到超时）；当前没有目标。**`arrived` 时 `throttle` 为 0，目标被清空**——你必须换一个新目标。`target` 是当前路点或 `null`。
```js
const m = api.navigate(self, en.x, en.y, { arrive: 4 });   // 逼近到 4 格就停
return { turn: m.turn, throttle: m.throttle, aim, fire: aligned, debug: { moveTo: m.target } };
```
注意：`navigate` 与 `roam` 共用同一份导航状态，**同一帧只能调用其中一个**；每帧换目标点会导致频繁重规划（慢且僵硬），尽量让目标稳定 ≥ 0.5 秒。

#### `api.stopNavigate()`
清空导航目标（之后 `navigate` 返回 `arrived: true`）。

---

#### `api.pickRoamPoint(self, { minD = 5, maxD = 16 } = {}) → Point`
随机空格中心，离你 `minD~maxD` 格，**偏好你去得少的 4×4 区域**（内部访问计数）。找不到返回地图中心。
```js
const p = api.pickRoamPoint(self, { minD: 6, maxD: 14 });
const m = api.navigate(self, p.x, p.y);
```

#### `api.coverFrom(self, fromX, fromY, maxR = 6) → Point | null`
`maxR` 格内**离你最近**的空格中心，且从该格中心**看不到** `(fromX, fromY)`（有墙挡着）。没有 → `null`。
```js
const cover = api.coverFrom(self, en.x, en.y, 7);
if (cover) { const m = api.navigate(self, cover.x, cover.y); /* ... */ }
```

#### `api.defensiveSpot(self, maxR = 7, exclude = null) → Point | null`
`maxR` 格内"开口最少"的空格中心：按 `(4 − 四邻空格数)×2 + (8 − 八邻空格数)×0.6 − 距离×0.12 + 随机` 打分取最高，并用寻路验证可达（前 6 名）。`exclude` 是 `Set<string>`，元素为 `"x,y"` 整数格键，用于排除不想再去的格子。没有 → `null`。
```js
const bad = new Set();
let s = api.defensiveSpot(self, 8, bad);
// 走不到时：bad.add(`${Math.floor(s.x)},${Math.floor(s.y)}`); 再选
```

#### `api.evadePoint(self, awayAngle, distance = 6) → Point`
大致沿 `awayAngle`、约 `distance` 远的空格（随机 ±0.7 弧度散布，最多试 24 次）。找不到返回你自己的位置。
```js
const p = api.evadePoint(self, api.angleTo(en, self), 7);
```

---

#### `api.roam(self, obs, opts) → RoamCmd`
**一行实现搜索敌人**。自动记录最近看到的敌人；按优先级选目标并导航：
1. `memory` 秒内见过敌人 → 去最后目击位置，`label = '追击'`；
2. 否则，若 `obs.sounds` 里还有枪声（它只保留**最近 2.5 秒**的开火）→ 去估算的开火点（以听到那一刻自己的位置推算一次），`label = '循声搜索'`；
3. 否则 `pickRoamPoint` 探索，`label = '搜索'`。

`opts`：`memory`(8)、`minD`(5)/`maxD`(16)、`listen`(true)、`breakWalls`(false)、`throttle`(不填=1)、`timeout`(10)、`heardHold`(1.5)、`arrive`(0.9)。
- 循声有迟滞：当前声源至少追 `heardHold` 秒才换新声源（除非新枪声 < 4 格或近了一半以上）——多方混战里枪声此起彼伏，每来一声就改目标会让车原地打转。声源估算点落进墙里会吸附到最近空格，走不到的声源直接放弃。
- 巡逻点到达半径 `arrive` 为 0.9 格（"去看看这一片"，不是精确坐标）；`navigate` 超时走不到的巡逻点 20 秒内不再选，选点时优先可达（最多 3 次寻路）。
- 锁圈：圈外时 `roam` 直接返回 `api.zoneAvoid` 的 `进圈` 指令；巡逻点、循声/追击目标都在下一步的安全圈内才有效（圈外的目标让锁圈去解决）。
- `breakWalls: true`：追击时若 3.2 格内有砖墙直挡 → 返回 `aim`（指向砖墙）与 `fire: true`，`label = '破墙'`。
- `throttle`：乘在返回的 `throttle` 上（如 0.7 慢速巡逻）。
返回 `{ turn, throttle, arrived, target, aim?, fire?, label }`；`arrived` 表示刚到达并已自动换下一个巡逻点（**通常直接使用返回值即可，不必处理**）。
```js
const r = api.roam(self, obs, { memory: 10, breakWalls: true });
return { turn: r.turn, throttle: r.throttle, aim: r.aim ?? self.heading, fire: !!r.fire, debug: { moveTo: r.target, label: r.label } };
```

---

## 6. 行为配方：目标 → API

| 我想让它… | 做法 |
| --- | --- |
| 打中移动中的敌人 | `aim = api.leadAngle(...)`；`\|api.angleDiff(self.turret, aim)\| < 0.1` 时 `fire: true` |
| 逼近到 D 格就停 | `api.navigate(self, en.x, en.y, { arrive: D })` |
| 保持远距离 | `en.dist < D` 时 `api.navigate(self, …evadePoint(away))` 或 `api.steerTo(self, api.angleTo(en, self), 1, { dist: en.dist })`（目标在身后时先原地转身） |
| 绕着敌人转 | `api.steerTo(self, api.angleTo(self, en) ± π/2, 0.9)`，每 1.5~3 秒随机换边 |
| 躲炮弹 | `const d = api.dodge(self, obs.bullets); if (d) return {...d, ...}` |
| 找掩体 | `api.coverFrom(self, en.x, en.y, 7)` → `navigate` |
| 躲锁圈 | `const zm = api.zoneAvoid(self, obs); if (zm && self.inZone === false) return {...zm, ...}`（圈外最优先；靠边快收缩时边打边进圈） |
| 判断某点是否安全 | `api.inZone(x, y, 2)`（按下一步收缩后的半径算） |
| 固守死角 | `api.defensiveSpot(self, 8, badSet)` → `navigate`；到达后 `turn` 朝向来敌方向、炮塔扫 |
| 看不见敌人时找人 | `api.roam(self, obs, { memory, breakWalls })` |
| 追击路上有砖墙 | `api.roam(..., { breakWalls: true })`，或自己 `raycast` 到砖就 `aim + fire` |
| 残局主动出击 | `if (obs.aliveTeams <= 2 && 开局阵营数 > 2)` → 放弃固守，`api.roam` 加大 `memory`（1v1 不算残局） |
| 炮塔预置到枪声方向 | `obs.sounds.length ? latest(obs.sounds).angle : self.heading`（`obs.sounds` 只保留 2.5 秒，为空时必须回退；`angle` 是听到那一刻从我出发的角度，自己移动后会过时） |
| 判断炮口是否被墙挡 | `api.raycast(self.x, self.y, self.turret, 0.8, 0).hit === 'wall'` |

---

## 7. Demo A：进攻型「突袭者」

**目标**：尽快找到敌人并贴近缠斗，以火力密度换取命中。
**决策表**（每帧从上到下，命中即返回）：

| # | 条件 | 动作 | 用到的 API |
| --- | --- | --- | --- |
| 1 | 有炮弹将命中 | 侧闪 | `dodge` |
| 2 | 看得见敌人，`dist > 6` | 逼近到 4 格，预判瞄准，误差 < 0.12 开火 | `navigate(arrive:4)`, `leadAngle`, `angleDiff` |
| 2 | `2.5 ≤ dist ≤ 6` | 以敌人为圆心环绕（每 1.5~3 s 随机换边） | `steerTo(±π/2)` |
| 2 | `dist < 2.5` | 倒车拉开 | `steerTo(away, {dist})` |
| 3 | 看不见敌人 | 追目击/循声/探索，砖墙挡路就轰开；炮塔朝上次目击或枪声 | `roam({breakWalls})`, `obs.sounds` |

残局（开局 > 2 方且 `aliveTeams ≤ 2`）把 `memory` 从 10 提到 20 秒，追得更狠；1v1 里恒用 10。

```js
// ── strategies/demo-attack.js ──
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
```

**读法**：`create` 里的 `mem` 是跨帧记忆；`decide` 是一张优先级表；每个分支都填了 `debug.label`，页面上能看到它当前在想什么。

---

## 8. Demo B：防守型「守望者」

**目标**：用位置优势换血量优势——守在开口最少的死角，等对手来；打不过就换位。
**决策表**：

| # | 条件 | 动作 | 用到的 API |
| --- | --- | --- | --- |
| 1 | 有炮弹将命中 | 侧闪 | `dodge` |
| 2 | 瞄准 | 有敌人：预判、误差 < 0.08 才开火；否则朝上次目击/枪声/中心 ±0.6 弧度扫描 | `leadAngle`, `angleDiff` |
| 3 | 开局 > 2 方且 `aliveTeams ≤ 2` | 放弃固守，主动出击 | `roam({breakWalls})` |
| 4 | 血量 < 40% 且看得见敌人 | 去能挡住敌人视线的掩体 | `coverFrom`, `navigate` |
| 5 | 血量 < 40% 且看不见敌人 | 换阵地 | `defensiveSpot(exclude)` |
| 6 | 没有阵地 / 未到阵地 | 选死角并进驻；走不到（`navigate` 超时）则拉黑该格 | `defensiveSpot`, `navigate({timeout:8})` |
| 7 | 在阵地上 | 车头朝来敌方向，炮塔扫描，守 20 秒无接触就换阵地 | — |

```js
// ── strategies/demo-defense.js ──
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
```

**读法**：注意它用 `Set` 记录"走不到/守腻了"的格子传给 `defensiveSpot` 的 `exclude`，避免在同一个点死磕；残局判断让它不会坐以待毙。

---

## 9. 中性示例（基线）

这是官方的"中性示例"（`strategies/example.js`，规范的最小实现），标准测试的基线对手。它只做三件事：躲弹、对可见敌人预判开火并逼近到 4 格站桩输出、看不见时巡逻。别小看它：车体停下时命中率很稳，锁圈把人赶拢后它常常能拉一个垫背——在默认阵容里处于中游。

```js
// ── strategies/example.js ──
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
```

---

## 10. 加载与验证

### 10.1 放进游戏

| 方式 | 做法 |
| --- | --- |
| 开发包（推荐） | 在 `strategy-kit/<id>.js` 编写 → `node strategy-kit/check.mjs <id> --install`：达到「可用」后自动复制到 `strategies/<id>.js`（官方 Demo/示例也在那里，**不要覆盖它们的文件名**）。`npm start` 启动后刷新页面，下拉框里即出现 |
| 页面粘贴 | 左栏「➕ 策略」→ 粘贴代码 → 「加载并保存」；存在浏览器里，可删除 |

文件不合规时，`check.mjs` 会指出具体原因（例如 `id 必须是 1~32 位字母、数字、_ 或 -`、`包含 import`），页面对话框也会显示。

### 10.2 不开浏览器验证：一条命令

在仓库根目录 `TankBench/` 下：

```bash
node strategy-kit/check.mjs mybot.js                     # 按 STRATEGY_STANDARD.md 逐级判定（约 6~12 秒）
node strategy-kit/check.mjs mybot.js --quick             # 3 场冒烟，几秒出结果
node strategy-kit/check.mjs mybot.js --install           # 达到「可用」后顺手复制到 strategies/
node strategy-kit/list.mjs                              # 系统里有哪些策略可当对手（含其它 AI 安装的）；--vs <写法> 纳入训练
node strategy-kit/check.mjs mybot.js --vs demo-attack,versions/mybot.v2.js --seed dev --games 10   # 训练：指定对手（任意策略），不评级
node strategy-kit/rank.mjs --round-robin versions/mybot.v1.js versions/mybot.v2.js mybot.js          # 训练：自博弈梯子（两两对打）
```

输出示例：
```
策略标准检查  mybot.js  (1v1；对手为官方三策略；种子=standard)
  id="mybot"  name="我的机器人"
✔ L0 合规    结构 / 零 import / 禁用项 / 试运行 均通过
  对手 example       20 场：胜 13  平 1  异常 0  超时回合 2/60  击杀 24  命中率 78%
  ...
✔ L1 可用    ...
✔ L2 良好    ...
✘ L3 优秀    ...
结论：良好（L2）。目标「良好」已达到 ✓。耗时 31s
```
- 退出码：0 达到目标等级、1 未达到、2 文件无法加载——可直接用于脚本。
- 「异常」= `decide()` 真实抛出异常的次数（战报面板每 3 秒最多显示 1 条，所以面板条数会少一些）；**出现异常的版本不合格（分数 0、退出码 1），先修异常再谈分数**。
- 「命中率」= 命中坦克的炮弹 / 发射的炮弹（打墙、打空不算），只作诊断，不是标准指标。
- `超时回合` 多说明找不到人或太保守；`--verbose` 可看每场比分。
- 想看一局的**过程**（地图、你的 `api.log()` 打点、击杀、异常及其在策略文件里的出错行、decide 耗时）：`node strategy-kit/run.mjs <文件> --vs demo-attack`；多方用 `--teams 4`，复现加 `--seed`。
- 想看逐帧真值与死因：`record.mjs` + `analyze.mjs`，见 RECORDING.md。
- 页面里打开「意图」开关可看到 `debug` 标记；`api.log()` 输出在左栏战报。

---

## 11. 检查清单与常见坑

### 11.0 来自实测的经验法则

这些结论来自对官方 Demo 的 24 场×3 回合对照实验，写策略前先记住：

0. **躲弹时炮塔照常瞄准开火。** `api.dodge` 只返回 `turn/throttle`，`aim/fire` 由你决定：`{ ...dodge, aim, fire }` 让你边闪边打。这是实测里最有效的单一改动——车体转向躲避的瞬间，炮塔仍独立指向对手。
0b. **`obs.sounds` 只有 2.5 秒。** 自己实现循声逻辑时，要像 `api.roam` 那样把枪声缓存进 `create` 闭包里的记忆，并对 `obs.sounds` 为空做回退，否则 `latest()` 会得到 `null`。
1. **火力密度 > 射击洁癖。** 对齐了就打。给开火加"先确认弹道无阻挡"之类的前置条件会让射击数下降 10~20%，回合胜率随之明显下降——因为每一发炮弹同时在逼迫对手躲弹、打断它的瞄准。
1b. **锁圈收缩前就该动身。** 实测锁圈把 1v1 平局从 16% 压到 0、超时从 18% 压到 0：固守型打法在 40 秒后必须放弃边缘阵地，否则圈外掉血 + 对手进圈 = 两头挨打。用 `api.zoneAvoid` 规避；自己写逻辑时看 `obs.zone.nextT`（下一步开始时刻）与 `nextR`，提前 8 秒动身，别等 `self.inZone === false`。
2. **5 格内不要躲弹。** 炮弹 0.3 秒就到，横移来不及；此时最优解是先把对手打掉。
3. **横向移动才躲得开。** 车体不能横移，所以"躲"= 把车头转到垂直于弹道的方向再前进（`api.dodge` 已这样做）。面对敌人前后伸缩毫无躲弹作用。
4. **死角射口窄，容易打墙。** 对齐阈值随距离收紧（如 `min(0.08, 0.45/dist)`）；即便如此仍会有三成炮弹被途中掩体挡下——这是防守型打法的固有代价。
5. **远处的移动目标打不中。** 炮弹飞 0.6 秒以上时，对手早就改变位置；只在 < 7~9 格或目标几乎静止时开火。
6. **让对手来追你时，你占便宜。** 逼近的一方要穿过开阔地，守着不动、炮塔提前对准其来向的一方先开火。但一旦被贴到 4 格，静止方就是活靶——要么横向机动，要么换位。
7. **1 格宽的走廊不要斜着走。** `navigate` 已自动做 L 形对齐；自己用 `steerTo` 时注意 `self.blocked`。

**提交前逐条确认**
- [ ] `id` 唯一、1~32 位字母数字 `_` `-`；`name` 非空
- [ ] 没有任何 `import`；没有 `setTimeout`/`Promise`/`async`
- [ ] 只用 `api.rng`，没有 `Math.random`；没有 `console`/DOM/网络
- [ ] 开车用 `navigate` / `steerTo` / `roam`（自己写转向极易顶墙卡死）
- [ ] `navigate`/`roam` 同一帧只调一个；每帧寻路 ≤ 2 次
- [ ] 填了 `debug.label`；躲弹分支的 label 含"躲"字（死亡报告靠它统计躲闪反应）
- [ ] 关键分支有 `api.log()` 打点，`node strategy-kit/run.mjs <文件>` 能看懂它每步在想什么、没有异常（异常会给出策略文件里的行号）
- [ ] 可调参数放在模块的 `params` 字段里、`create(api, params)` 用 `{ ...默认值, ...params }` 合并（`sweep.mjs` 才能扫；值必须是 JSON 类型）
- [ ] `node strategy-kit/check.mjs <文件>`：至少「可用」，目标「良好」

**常见坑**
1. `aim` 是绝对角度，不是相对车体；用 `api.angleTo` 算。
2. 炮塔每步最多转 0.063 弧度：目标绕圈时提前把 `aim` 给到预判角，并适当放宽对齐阈值。
3. 车不能横移：`api.dodge` 已经把"侧移"翻译成"转向 90° 再前进"。
4. 敌人从 `obs.enemies` 消失 ≠ 死了，通常是被墙挡了视线；用 `roam` 追。
5. `navigate` 返回 `arrived: true` 时油门为 0 且目标已清空——要换目标。
6. 别每帧换导航目标（会不停重规划）；目标点至少稳定 0.5 秒。
7. 倒车比前进慢且炮塔在车体中心（倒车不影响射击）——但别把倒车当移动手段。
8. 贴墙时厚射线的侧向起点可能落在墙里而被忽略；`blocked` 才是顶墙的可靠信号（`steerTo` 已处理）。

---

## 12. 常量表（`api.config`）

| 键 | 值 | 单位 | 含义 |
| --- | --- | --- | --- |
| `maxHp` | 100 | | |
| `damage` | 22 | | 单发伤害 |
| `maxSpeed` / `reverseSpeed` | 3.4 / 2.2 | 格/秒 | |
| `accel` | 10 | 格/秒² | |
| `turnRate` / `turretRate` | 2.8 / 3.8 | 弧度/秒 | |
| `fireCooldown` | 0.8 | 秒 | |
| `tankHalfSize` | 0.4 | 格 | 车体碰撞半宽 |
| `bulletSpeed` / `bulletLife` | 14 / 1.6 | 格/秒、秒 | 射程 ≈ 22 格 |
| `sensorRange` / `sensorNoise` | 13 / 0.12 | 格 | 视野半径、敌位置噪声 |
| `soundRange` | 24 | 格 | 听得到枪声的半径 |
| `roundTimeLimit` | 90 | 秒 | |
| `roundTimeLimit` | 180 | 秒 | |
| `zone.hold` / `zone.stepEvery` / `zone.ramp` | 40 / 10 / 3 | 秒 | 锁圈：40 s 后每 10 s 收一步，每步 3 s 内收完 |
| `zone.steps` / `zone.minR` | 12 / 5 | 步、格 | 共 12 步（160 s 收完），最小半径 5 格 |
| `zone.dps` | 6 | 血/秒 | 圈外掉血（满血 100 在圈外约 17 秒耗尽） |

其它固定值：倒计时 1.6 s；回合间 3.2 s；炮口距车心 0.72 格；炮弹半径 0.1（命中判定：与坦克圆心距 < 0.5）；砖耐久 2 发；枪声保留 2.5 s；策略异常上限 60 次/回合；坦克互推最小圆心距 0.8；锁圈淘汰不记功于任何队伍；超时判定 = 血量比 × 参与度系数（命中 0 次 ×0.6 / 1 次 ×0.8 / ≥2 次 ×1）。
