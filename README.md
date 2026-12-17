# 坦克大战 · WebGPU 策略自主对战

一个完全跑在浏览器里的坦克大战：**WebGPU 渲染**（不可用时自动退回 Canvas2D）、**2~8 方混战**、**每回合随机地图**、**每个阵营由一段代码（策略）自主控制**。

框架自带两个参考 Demo——**进攻型「突袭者」**与**防守型「守望者」**——和一个最小示例（三者互有胜负，互为基线）。新策略由人或 AI 在独立的开发包 **[`strategy-kit/`](strategy-kit/README.md)** 里编写：
只需读一份 **[strategy-kit/STRATEGY_SPEC.md](strategy-kit/STRATEGY_SPEC.md)**（目标 → 世界模型 → API 参考 → 行为配方 → Demo 逐段讲解），
写完用 **一条命令** `node strategy-kit/check.mjs <文件>` 按 **[策略标准](strategy-kit/STRATEGY_STANDARD.md)**（合规 → 可用 → 良好 → 优秀）判定并安装；AI 还能按 [TRAINING.md](strategy-kit/TRAINING.md) 在 headless 下**打分（`--json`）、记录历史（`--log`）、多版本排名（`rank.mjs`）并自我迭代**，**不需要阅读框架代码**。

![进攻 vs 防守](docs/screenshot-duel.png)

| 4 方混战（攻/守/示例轮换） | 策略对话框：粘贴即参战 |
| --- | --- |
| ![4 方](docs/screenshot-4way.png) | ![策略](docs/screenshot-strategies.png) |

## 快速开始

```bash
cd tank-battle
npm start            # = node server.mjs，零依赖；默认 http://127.0.0.1:8080/
```

打开页面先进入**准备阶段**，不自动开局：场地只画空地面，中央显示「准备就绪」，右侧记分板实时预览当前阵容。在左栏选好阵营数量、每队策略、回合数、地图种子、速度后，点「▶ 开始新一局」（或按 Enter）才开打。默认 2 方为「进攻演示 vs 防守演示」，4 方起轮流分配 Demo 与示例；比赛中切换某队策略立即生效，改阵营数 / 回合数会重开一局。
所有策略——官方的两个 Demo、最小示例，以及你或 AI 写的策略——都放在 **`strategies/` 文件夹**里；第三方（其它 AI/人单独训练）的策略放在 **`third-party/`**。`npm start` 的 Node 服务器会**自动扫描这两个文件夹的顶层 `.js`**，放入后刷新页面即可在下拉框里选到。区别只有一个：`strategy-kit/list.mjs` 不列出 `third-party/`，用 kit 训练的 AI 不会把它当成对手。
（用其它静态服务器如 `python3 -m http.server` 也能打开页面，但只会加载 `strategies/manifest.json` 里列出的官方策略；新策略需手动加进清单，或在页面里"粘贴"。）

浏览器：支持 WebGPU 的 **Chrome / Edge 113+、Safari 18+、Firefox 141+**。页面先用 Canvas2D 渲染准备阶段，WebGPU 在后台初始化（左下角显示进度），就绪后自动切换；失败会显示原因并提供"重试"。

URL 参数：`index.html?teams=4&rounds=5&speed=2&seed=abc123&strategies=demo-attack,demo-defense&autostart=1&zone=0`（`autostart` 跳过准备阶段直接开局，工具与截图用；`zone=0` 关闭锁圈）

## 规则与界面

- **阵营**：2~8 方，每方 1 辆坦克。**赛制**：默认 5 回合，每回合一张新的随机对称地图，回合胜者 +1 分，最终分高者夺冠。超时（180 s）按存活坦克剩余血量比例 × 参与度系数判定。
- **坦克**：车体朝向决定移动（前进 3.4 格/s、倒车 2.2 格/s），炮塔独立旋转，开火冷却 0.8 s，单发 22 伤害，100 HP。砖墙可轰碎（2 发），钢墙不可摧毁。
- **锁圈**：开局 40 秒全场开放，之后每 10 秒向场地中心收一步（3 秒内收完，共 12 步，160 秒收到半径 5 格），圈外每秒掉 6 血——不交战靠躲是赢不了的；超时判胜还要乘参与度系数（本回合命中坦克 0 次 ×0.6、1 次 ×0.8、≥ 2 次 ×1）。官方策略都会用 `api.zoneAvoid` 规避锁圈。
- **感知**：策略只能"看到"13 格内视线无遮挡的敌人（位置带噪声），能"听到"24 格内的枪声方向，能感知来袭炮弹，能看到锁圈 `obs.zone` 与自己是否在圈内 `self.inZone`。
- **界面**：左栏控制 + 战报，右侧记分板，坦克标签实时显示策略意图；`意图` 开关显示感知圈/炮塔指向/目标点。
- **快捷键**：空格 暂停 · N 换图 · Enter 新局 · 1-5 速度 · I/L/P 覆盖层 · Z 锁圈 · Esc 关闭对话框

## 写策略：在 strategy-kit 里，读一份文档，跑一条命令

```bash
node strategy-kit/new.mjs mybot "我的机器人"        # 1. 从模板新建
#                                                   2. 按 strategy-kit/STRATEGY_SPEC.md 填写 decide()
node strategy-kit/check.mjs mybot.js --install     # 3. 一条命令：按标准判定 → 达到「可用」即安装到 strategies/
```

| 文件 | 内容 |
| --- | --- |
| `strategy-kit/STRATEGY_SPEC.md` | **唯一需要阅读的文档**（约 1000 行）：目标与胜负规则；60 Hz 世界模型与坦克运动学；坐标系；模块契约；**API 参考**（完整 TypeScript 声明 + 每个 `obs`/`cmd`/`api` 的签名、参数、返回、语义、示例）；行为配方（"我想让它做 X" → 用哪些 API）；两个 Demo 的完整代码与决策表；实测经验法则；检查清单 |
| `strategy-kit/STRATEGY_STANDARD.md` | 策略标准：四级指标、固定对手与地图种子（可复现）、输出解读 |
| `strategy-kit/check.mjs` | **一条命令**判定并给出 ✔/✘ 结论，退出码可脚本化；`--quick` 冒烟、`--seed` 换地图、`--install` 安装 |
| `strategy-kit/new.mjs` / `template.js` | 起手骨架 |

- 策略文件**零 `import`**：预判、躲弹、避墙转向、A* 导航、巡逻、掩体、选点等能力全部通过 `api.xxx()` 提供。
- 编辑器提示：`strategies/strategy-api.d.ts`，在策略文件首行加 `/// <reference path="../strategies/strategy-api.d.ts" />`。
- 更多玩法（换对手、多方混战、看每场比分）：`node tools/try-strategy.mjs <文件> --vs demo-attack --games 10 --teams 4`。
- 谁最强（不开浏览器）：`node tools/tournament.mjs`——自动找出全部策略（官方 + 第三方）两两 1v1 各 100 局，取前 4 名跑 100 局混战，打印排名、两两胜率矩阵和每一方的 K/D；`--games 20` 快速版，`--json` 机器可读；默认随机种子（第一行打印，`--seed <值>` 可复现）。
- 要看**过程**而不只是比分：`node strategy-kit/record.mjs <文件> --vs demo-attack --games 4` 把逐帧真值 + 策略的输入 `obs` / 输出 `cmd` + 全部事件（开火 / 命中 / 撞墙 / 击杀…）录成 NDJSON，再 `node strategy-kit/analyze.mjs .records/xxx.ndjson --team 0` 得到死亡报告（每发命中为什么没躲开 + 改哪里）。入口、文档都在 `strategy-kit/`（[RECORDING.md](strategy-kit/RECORDING.md)），AI 只看 kit 目录即可完成"打分 → 查死因 → 迭代"的全流程。

## 架构

```
tank-battle/
├─ strategy-kit/                   ★ 策略开发包（作者与 AI 只需进入这里）
│  ├─ README.md                    三步流程：新建 → 编写 → 检查/安装
│  ├─ STRATEGY_SPEC.md             ★ 唯一需要阅读的策略开发规范（含 API 参考与两个 Demo 全文）
│  ├─ STRATEGY_STANDARD.md         ★ 策略标准：合规 / 可用 / 良好 / 优秀 的精确指标
│  ├─ check.mjs                    ★ 一条命令按标准判定（退出码 0/1/2；--json 分数；--log 历史）
│  ├─ run.mjs                      ★ 跑一局看过程：地图、api.log 打点、击杀、异常出错行、decide 耗时
│  ├─ record.mjs / analyze.mjs     ★ 录逐帧日志 / 出死亡报告（入口在本目录；格式与流程见 RECORDING.md）
│  ├─ TRAINING.md                  ★ AI 自我提升循环（headless 打分 → 对比 → 迭代）
│  ├─ sweep.mjs                    ★ 参数扫描 + 并行评估（策略把旋钮放进 params 字段，规范 4.4 节）
│  ├─ rank.mjs / lib/eval.mjs      多版本同种子排名、直接对打；评估实现
│  ├─ new.mjs / template.js        新建策略骨架
│  └─ <你的策略>.js                在这里试验；--install 后才进入 strategies/
├─ strategies/                     ★ 游戏实际加载的策略（服务器自动扫描）
│  ├─ demo-attack.js               官方 Demo·进攻型「突袭者」（规范第 7 节）
│  ├─ demo-defense.js              官方 Demo·防守型「守望者」（规范第 8 节）
│  ├─ example.js                   最小示例 / 标准测试的基线对手（规范第 9 节）
│  ├─ strategy-api.d.ts            策略 API 的 TypeScript 类型声明
│  └─ manifest.json                官方策略清单（仅无自动发现的静态服务器使用）
├─ third-party/                     第三方策略，一个策略一个文件（页面自动扫描顶层 *.js，不递归子目录）
│  ├─ dpv4-1flash1214.js            DP 训练出的策略（1v1 94.8、混战 75.0，均为「优秀」）
│  ├─ glmv5-4_1217.js               glm-5.4 训练出的「枪骑兵」（1v1 95.5、混战 69.4，均为「优秀」）
│  ├─ kimiv3-1pro1217.js            kimi3.1pro 训练出的「猎影·Ares」（1v1 85.3、混战 71.7，均为「优秀」）
│  ├─ gptv6-1sol1217.js             gpt-6.1-sol 训练出的「自适应训练者」（1v1 68.0、混战 52.2，均为「可用」）
│  └─ gptv6-3astra1217.js           gpt-6.3-astra 训练出的「自训战术家」（1v1 92.8、混战 92.2，均为「优秀」）
│                                   ※ strategy-kit 的 list.mjs 不扫描这里、按 id 也解析不到：只读 kit 的 AI 看不到第三方策略，
│                                     不会把它们纳入训练对手池（想针对它训练，显式传路径：--vs third-party/dpv4-1flash1214.js）
├─ server.mjs                      零依赖静态服务器 + 自动扫描 strategies/ 与 third-party/
├─ index.html / style.css          页面骨架与样式（HUD 全部是 DOM）
├─ src/main.js                     入口：加载策略 → Canvas2D 先跑 → WebGPU 就绪后切换
├─ src/engine/                     纯逻辑，不依赖 DOM（可在 Node 中无头运行）
│  ├─ config.js                    可调参数与队伍配色
│  ├─ rng.js / math.js             可复现随机数、角度/向量工具
│  ├─ map.js                       随机地图：四向镜像 + 出生点 + 连通性修复
│  ├─ pathfind.js                  网格 A*
│  ├─ strategy_api.js              ★ 策略 api 的实现（与规范第 5 节一一对应）
│  ├─ world.js                     坦克/炮弹/墙体/粒子/碰撞/回合判定
│  ├─ sensor.js                    世界真值 → 某辆坦克的 obs
│  └─ match.js                     赛制：多回合、计分、换图、冠军
├─ src/render/
│  ├─ shaders.js                   WGSL：程序化地面 + 实例化 SDF 图元
│  ├─ drawlist.js                  世界 → 实例数组（墙/坦克/炮弹/粒子/意图覆盖层）
│  ├─ renderer.js                  WebGPU 渲染器（异步管线、阶段状态、超时）
│  ├─ canvas2d.js                  同接口的 Canvas2D 后备渲染器
│  └─ view.js                      画布尺寸与视图计算
├─ src/strategies/loader.js        校验 + 文件夹发现 + 粘贴策略（localStorage）
├─ src/ui/hud.js                   控制面板、记分板、战报、标签、横幅、策略对话框
├─ tools/
│  ├─ try-strategy.mjs             灵活对战工具（换对手 / 多方 / 看比分）
│  ├─ tournament.mjs               锦标赛：全部策略两两 1v1 各 N 局 → 前 4 名混战 N 局，输出每方 K/D（并行，约 4.5 分钟）
│  ├─ lib/strategies.mjs           按 id 或路径加载策略（check / try / diag 共用）
│  ├─ headless.mjs                 引擎自检（npm test）
│  ├─ diag.mjs                     逐秒/逐帧诊断某辆坦克
│  ├─ record.mjs                   运行时记录器实现（kit 入口 strategy-kit/record.mjs）：逐帧真值 + obs/cmd + 事件 → NDJSON
│  ├─ analyze.mjs                  死亡报告实现（kit 入口 strategy-kit/analyze.mjs）：受击时间线、死因分类、结论、逐帧窗口
│  ├─ cdp-check.mjs                无头 Chrome 真跑页面：收集异常 + 截图
│  ├─ build-spec.mjs               把 Demo/类型声明源码同步进规范文档
│  └─ fixtures/spec-hunter.js      只依据规范写的测试策略
└─ docs/                           截图
```

**模拟**：固定 60 Hz 步长，所有随机性来自种子（地图、噪声、策略各自的 `rng`），同一 `seed` 可完整复现。策略抛异常会被捕获并记入战报，连续 60 次后该坦克停车。
**渲染**：WebGPU 两条管线共用一组绑定。地面是全屏三角形在片元着色器里程序化绘制；其余所有东西是**同一个实例化管线**里的单位四边形，用 SDF 画圆角矩形/圆/环/菱形/三角形/空心框/辉光，整帧 2 个 draw call。Canvas2D 后备渲染器按同样规则用路径复刻。

## 测试

```bash
npm test                               # 单元测试（node:test，零依赖，并行约 15 s）+ headless 自检（2~8 方示例内战）
npm run test:unit                      # 只跑单元测试
node --test test/engine/world.test.mjs # 单跑一个文件
```

`test/` 按源码结构分目录，每个文件可独立运行：

| 目录 | 覆盖 |
| --- | --- |
| `engine/` | math、rng、config 自洽性、地图生成（四向镜像、出生点等距、连通性）、寻路、world 规则（运动学、碰撞、炮弹、击杀、超时判定、锁圈、策略异常处理、确定性）、sensor、strategy_api 全部方法与 NaN 守卫、match 赛制 |
| `strategies/` | 加载器校验与 params、官方策略 / 模板 / 参考策略的合规与冒烟对局、`strategy-api.d.ts` 与规范嵌入代码的同步 |
| `render/` + `ui/` | 绘制列表、视图计算、WGSL 结构契约（与 renderer 的 uniform 偏移一致）、Canvas2D（假上下文）、HUD（假 DOM） |
| `kit/` | 参数解析、评估库（分数 / 等级 / 对打 / 循环赛）、check / rank / sweep / run / new 的子进程集成 |
| `tools/` | 录制 → 死亡报告链路、build-spec 幂等、静态服务器、try-strategy、diag、tournament（锦标赛） |

共用的脚本化策略、空竞技场、步进与事件收集工具在 `test/helpers.mjs`。

## 维护约定

- 修改 `api` 能力 → 同步改 `strategy_api.js`、`strategies/strategy-api.d.ts`、规范第 5 节；修改 Demo/示例 → 运行 `node tools/build-spec.mjs` 把代码同步进 `strategy-kit/STRATEGY_SPEC.md`；调整标准 → 同步改 `STRATEGY_STANDARD.md` 与 `check.mjs` 的阈值。
- 改动引擎、kit 或工具后运行 `npm test`；修 bug 先补一条能复现它的用例。
- 第三方策略放 `third-party/<id>.js`（工作文件进子目录），不要放进 `strategies/` 或 `strategy-kit/`——那样会被 `list.mjs` 列出、进入所有 AI 的对手池。
- 参数集中在 `src/engine/config.js`。
