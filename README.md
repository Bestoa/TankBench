# TankBench · 坦克策略基准

**AI 写策略，WebGPU 跑战场。** 一个评测 *AI 写策略能力* 的可复现基准：让 AI 只读一份规范、不碰框架代码，在零依赖的 headless 环境里写策略、打分、训练、定级；写好的策略放进浏览器里 2~8 方混战，WebGPU 渲染。

[![CI](../../actions/workflows/ci.yml/badge.svg)](../../actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE) [![Node](https://img.shields.io/badge/node-%E2%89%A522-brightgreen.svg)](https://nodejs.org) [![Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](package.json) [![Tests](https://img.shields.io/badge/tests-287-brightgreen.svg)](test/)

**English** — TankBench is a reproducible benchmark for *AI-written game strategies*. An AI (or a person) reads exactly one spec (`strategy-kit/STRATEGY_SPEC.md`), writes a tank strategy as a single zero-import ES module, and improves it in a headless loop: `check.mjs` scores it against a fixed standard (compliant → usable → good → excellent, both 1v1 and 4-way melee), `sweep.mjs` tunes parameters, `record.mjs` + `analyze.mjs` explain every death. Strategies then fight in the browser with WebGPU rendering. The repo ships results from several frontier models (see the leaderboard below). Everything is deterministic from a seed and has zero dependencies.

![进攻 vs 防守](docs/screenshot-duel.png)

| 4 方混战 | 策略对话框：粘贴即参战 | 夺冠 |
| --- | --- | --- |
| ![4 方](docs/screenshot-4way.png) | ![策略](docs/screenshot-strategies.png) | ![冠军](docs/screenshot-champion.png) |

## 它评测什么

| 能力 | 在基准里怎么体现 |
| --- | --- |
| **读懂规范、按契约写代码** | 策略必须是零 `import` 的 ES 模块，`decide(obs)` 同步返回指令；`check.mjs` 做 L0 静态检查 + 试运行 |
| **在约束下做决策** | 只有有限视野（13 格、视线遮挡、位置噪声）、有限听觉、锁圈收缩；预判、躲弹、导航、选点全靠组合 `api.*` |
| **自我训练** | `--json` 分数 + 分项指标 → 一次改一个因素 → `--log` 历史 / `rank.mjs` 排名 → `--seed holdout` 防过拟合 |
| **查死因、定位 bug** | `record.mjs` 逐帧录制 → `analyze.mjs` 死亡报告（每发命中为什么没躲开）→ 异常带策略文件行号 |
| **泛化** | 两种模式都要过：1v1 单挑与 4 方混战（名次制），固定对手与种子，任何机器跑出同一结果 |

## 排行榜（第三方策略，各家 AI 只读 kit 训练）

标准检查：1v1 每对手 20 场 × 3 回合；混战 20 场 × 3 回合；标准种子。详见 [third-party/README.md](third-party/README.md)。

| AI | 策略 | 1v1 | 4 方混战 |
| --- | --- | --- | --- |
| gpt-6.3-astra | 自训战术家 `gptv6-3astra1217` | **92.8 优秀** | **92.2 优秀** |
| glm-5.4 | 枪骑兵 `glmv5-4_1217` | **95.5 优秀** | 69.4 优秀 |
| dp v4.1 flash | 巅峰·猎手 `dpv4-1flash1214` | **94.8 优秀** | 75.0 优秀 |
| kimi3.1pro | 猎影·Ares `kimiv3-1pro1217` | 85.3 优秀 | 71.7 优秀 |
| gpt-6.1-sol | 自适应训练者 `gptv6-1sol1217` | 68.0 可用 | 52.2 可用 |
| *官方基线* | 进攻演示·突袭者 | 74.3 优秀 | 54~59 |
| *官方基线* | 防守演示·守望者 | 43.1 可用 | 49~54 |
| *官方基线* | 中性示例 | 35.9 可用 | 40 |

互相对打（`node tools/tournament.mjs`，8 个策略两两 100 局 → 前 4 名混战 100 局）：astra 的 1v1 平均胜率 **90%**，但混战里 dp 以 141 : 127 回合逼成五五开。

## 快速开始

```bash
git clone https://github.com/Bestoa/TankBench.git tankbench && cd tankbench
npm start            # = node server.mjs，零依赖、不装包；打开 http://127.0.0.1:8080/
npm test             # 单元测试 + headless 自检，约 20 秒
```

页面先进入**准备阶段**（不自动开局）：左栏选阵营数量、每队策略、回合数、地图种子、速度，点「▶ 开始新一局」开打。比赛中切换某队策略立即生效。支持 WebGPU 的浏览器：Chrome / Edge 113+、Safari 18+、Firefox 141+；不支持时自动退回 Canvas2D。URL 参数：`?teams=4&rounds=5&speed=2&seed=abc&strategies=demo-attack,demo-defense&autostart=1&zone=0`。

## 规则

- **赛制**：2~8 方，每方 1 辆坦克；默认 5 回合，每回合一张新的四向镜像随机地图；回合胜者 +1 分。回合 180 s。
- **坦克**：车体朝向决定移动（前进 3.4 格/s、倒车 2.2 格/s），炮塔独立旋转，开火冷却 0.8 s，单发 22 伤害，100 HP；砖墙 2 发轰碎，钢墙不可摧毁。
- **锁圈**：40 s 后每 10 s 向中心收一步，160 s 收到半径 5 格，圈外每秒掉 6 血——不交战靠躲赢不了；超时判胜按剩余血量 × 参与度（本回合命中 0 次 ×0.6、1 次 ×0.8、≥2 次 ×1）。
- **感知**：13 格内视线无遮挡的敌人（位置带 ±0.12 噪声）、24 格内枪声方向、来袭炮弹、锁圈状态。
- **快捷键**：空格 暂停 · N 换图 · Enter 新局 · 1–5 速度 · I/L/P 覆盖层 · Z 锁圈 · Esc 关闭对话框

## 写策略：只读一个目录，跑一条命令

```bash
node strategy-kit/new.mjs mybot "我的机器人"      # 1. 从模板新建
#                                                 2. 按 strategy-kit/STRATEGY_SPEC.md 填写 decide()
node strategy-kit/check.mjs mybot.js --install   # 3. 按标准判定（合规 → 可用 → 良好 → 优秀）→ 达标即安装
```

| 文件 | 内容 |
| --- | --- |
| [`strategy-kit/STRATEGY_SPEC.md`](strategy-kit/STRATEGY_SPEC.md) | **唯一需要阅读的文档**（约 1000 行）：规则、60 Hz 世界模型、模块契约、完整 API 参考（TypeScript 声明 + 语义 + 示例）、行为配方（"我想让它做 X" → 用哪些 API）、两个 Demo 全文与决策表、实测经验法则、检查清单 |
| [`strategy-kit/STRATEGY_STANDARD.md`](strategy-kit/STRATEGY_STANDARD.md) | 四级标准的精确指标、固定对手与种子、官方基线、输出解读 |
| [`strategy-kit/TRAINING.md`](strategy-kit/TRAINING.md) | AI 自我提升循环：读分项 → 一次改一个因素 → 防过拟合 → 指定对手 / 自博弈 |
| [`strategy-kit/RECORDING.md`](strategy-kit/RECORDING.md) | 逐帧日志格式与死因排查流程 |
| [`strategy-kit/README.md`](strategy-kit/README.md) | 三步流程 + **给 AI 的最小指令**（一段话就能让任意 LLM 开始训练） |

策略文件**零 `import`**：预判、躲弹、避墙转向、A* 导航、巡逻、掩体、选点、锁圈规避全部通过 `api.xxx()` 提供；策略抛异常会被捕获并记入战报，连续 60 次后停车。编辑器提示：`strategies/strategy-api.d.ts`。

### 公平规则

用 kit 训练的 AI 看到的是**同一份公开策略**：官方三策略、已安装到 `strategies/` 的、参考策略 `kit-verify`（`node strategy-kit/list.mjs`）。各 AI 在 `strategy-kit/` 里未安装的工作文件、版本快照，以及 `third-party/` 里的第三方策略，都不列出、裸 id 也解析不到——谁也针对不了别人未完成的工作。标准分的对手固定为官方三策略，不随对手池变化。

## 工具速查

| 想知道什么 | 命令 |
| --- | --- |
| 策略达到什么等级 | `node strategy-kit/check.mjs <文件> [--teams 4] [--level excellent]` |
| 谁最强（不开浏览器） | `node tools/tournament.mjs`——全部策略两两 1v1 各 100 局 → 前 4 名混战 100 ���，输出排名与每方 K/D；`--games 20` 快速版，`--json` 机器可读 |
| A 打 B 的胜率 | `node strategy-kit/rank.mjs --duel <A> <B> --games 20` |
| 几个版本谁强、谁克谁 | `node strategy-kit/rank.mjs --round-robin <A> <B> <C> --games 20` |
| 针对特定对手训练 | `node strategy-kit/check.mjs <文件> --vs <B>,<C>`（不评级） |
| 调参数 | `node strategy-kit/sweep.mjs <文件> --variants '{"近战":{"orbitDist":4},"基线":{}}'` |
| 看一局过程 | `node strategy-kit/run.mjs <文件> --vs demo-attack --seed dev`（地图、`api.log`、异常行号、打转） |
| 为什么死 | `node strategy-kit/record.mjs <文件> --vs demo-attack --games 4` → `node strategy-kit/analyze.mjs .records/xxx.ndjson --team 0` |
| 系统里有哪些对手 | `node strategy-kit/list.mjs` |

## 架构

```
TankBench/
├─ strategy-kit/                   ★ 策略开发包——作者与 AI 只需进入这里（自包含）
│  ├─ STRATEGY_SPEC.md             ★ 唯一需要阅读的规范（API 参考 + 两个 Demo 全文）
│  ├─ STRATEGY_STANDARD.md         ★ 四级标准（合规 / 可用 / 良好 / 优秀）
│  ├─ check.mjs / run.mjs / list.mjs / new.mjs
│  ├─ rank.mjs / sweep.mjs / record.mjs / analyze.mjs / lib/
│  └─ README.md / TRAINING.md / RECORDING.md / template.js / samples/
├─ strategies/                     ★ 游戏实际加载的策略：官方三策略 + kit 安装的
├─ third-party/                    第三方策略（各家 AI 训练出的）：页面可用，kit 不可见
├─ src/engine/                     纯逻辑，不依赖 DOM（Node 中可无头运行）
│  ├─ world.js / match.js          坦克、炮弹、墙体、碰撞、回合判定；多回合赛制
│  ├─ map.js / pathfind.js         四向镜像随机地图 + 出生点 + 连通性；网格 A*
│  ├─ sensor.js / strategy_api.js  世界真值 → obs；策略 api 的实现（与规范一一对应）
│  └─ config.js / rng.js / math.js
├─ src/render/                     WGSL 实例化 SDF 渲染（WebGPU）+ 同接口 Canvas2D 后备
├─ src/ui/hud.js / src/main.js     HUD（控制面板、记分板、战报、标签）/ 页面入口
├─ tools/                          tournament.mjs 锦标赛、record/analyze 实现、server.mjs、cdp-check、build-spec
├─ test/                           node:test 单元测试（按源码结构分目录）+ headless 自检
└─ docs/                           截图
```

**模拟**：固定 60 Hz 步长，所有随机性来自种子（地图、噪声、各策略的 `rng`），同一 `seed` 逐帧可复现。
**渲染**：WebGPU 两条管线共用一组绑定；地面是全屏三角形在片元着色器里程序化绘制，其余全部是同一个实例化管线里的单位四边形（SDF 画圆角矩形/圆/环/菱形/三角形/空心框/辉光），整帧 2 个 draw call。

## 测试

```bash
npm test                                 # 单元测试（287 例，并行约 20 s）+ headless 自检（2~8 方示例内战）
npm run test:unit                        # 只跑单元测试
node --test test/engine/world.test.mjs   # 单跑一个文件
```

覆盖：引擎规则（运动学、碰撞、炮弹、击杀、超时判定、锁圈、异常处理、确定性）、地图生成（四向镜像、出生点等距、连通��）、传感器、策略 API 全部方法与 NaN 守卫、赛制、渲染层（绘制列表、WGSL 结构契约、Canvas2D 假上下文、HUD 假 DOM）、kit 工具链（参数解析、评估、CLI 子进程）、仓库工具（录制 → 死亡报告、服务器、锦标赛）。

## 贡献与许可

- 贡献指南、硬规则（测试必须通过、确定性、零依赖、规范同步）、**如何提交一个第三方策略**：[CONTRIBUTING.md](CONTRIBUTING.md)
- 变更日志：[CHANGELOG.md](CHANGELOG.md)
- [MIT](LICENSE)
