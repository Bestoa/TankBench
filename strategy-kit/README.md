# strategy-kit —— 策略开发包

在这里独立开发新策略，**不需要阅读游戏源码**；AI 只看本目录就能 headless 地**打分、对比、录制逐帧日志查死因、自我迭代**。

```bash
# 1. 新建（或直接手写）一个策略文件
node strategy-kit/new.mjs mybot "我的机器人"

# 2. 按 STRATEGY_SPEC.md 填写 decide()，然后一条命令检查是否达到标准
node strategy-kit/check.mjs mybot.js                 # 默认目标「良好」；--level excellent 冲「优秀」
node strategy-kit/check.mjs mybot.js --quick         # 改代码时的快速冒烟（每个对手 3 场）
node strategy-kit/check.mjs mybot.js --seed other    # 换一组地图再测一遍，确认不是运气

# 3. 达标后安装到游戏（复制到 ../strategies/），npm start 后刷新页面即可选用
node strategy-kit/check.mjs mybot.js --install

# AI 自我提升循环（见 TRAINING.md）：机器可读分数 + 历史 + 版本排名 + 参数扫描
node strategy-kit/check.mjs mybot.js --json --seed dev --games 10 --log   # {"score": 63.0, "level": 2, "params": {...}, ...}  1v1 分
node strategy-kit/check.mjs mybot.js --teams 4 --seed dev --log             # 4 方混战分（候选 + 三个官方策略同场，轮换出生位；两个都过才算）
node strategy-kit/sweep.mjs mybot.js --variants '{"近战":{"orbitDist":3},"远战":{"orbitDist":7},"基线":{}}' --games 10 --seed dev
                                                                        # 策略把旋钮放进 params 字段 → 不改源码并行扫参数，按 score 排名（规范 4.4 节）
node strategy-kit/rank.mjs versions/mybot.v3.js versions/mybot.v4.js mybot.js   # 同种子下多版本排名
node strategy-kit/rank.mjs --duel versions/mybot.v3.js mybot.js               # 直接对打（逐场轮换红蓝方；同一个文件也能和自己打）
node strategy-kit/rank.mjs --round-robin versions/mybot.v1.js versions/mybot.v2.js mybot.js   # 自博弈梯子：两两对打 → 胜率矩阵 + 排名

# 指定对手训练（对手可以是任何策略：strategies/ 里的 id、strategy-kit/ 里的文件、samples/kit-verify）；分数不与标准分可比、不评级
node strategy-kit/list.mjs                                                # 先看系统里有哪些策略（含其它 AI 安装的）；--json 机器可读
node strategy-kit/check.mjs mybot.js --vs demo-attack,versions/mybot.v2.js --seed dev --games 10     # 1v1：对每个对手各打 N 场
node strategy-kit/check.mjs mybot.js --teams 4 --vs demo-attack,demo-defense,kit-verify --seed dev    # 自定义 4 方混战阵容

# 跑一局看过程：地图、你的 api.log() 打点、击杀、异常（含策略文件里的出错行）、decide 耗时——写策略时最快的自调试方式
node strategy-kit/run.mjs mybot.js --vs demo-attack --seed dev            # 多方 --teams 4；只看红队 log（--team all 全部）

# 分数只说"哪个环节弱"，要说清"哪一秒为什么死"：录逐帧日志 + 死亡报告（见 RECORDING.md）
node strategy-kit/record.mjs mybot.js --vs demo-attack --games 4 --seed dev    # → .records/xxx.ndjson
node strategy-kit/analyze.mjs .records/xxx.ndjson --team 0                      # 每发命中的原因分类 + 结论 + 逐帧
```

## 文件说明

| 文件 | 给谁 | 作用 |
| --- | --- | --- |
| **`STRATEGY_SPEC.md`** | 策略作者（人或 AI）**唯一需要读的文档** | 目标、世界模型、坐标系、模块契约、**API 参考**（每个 `obs`/`cmd`/`api` 的签名/参数/返回/语义/示例）、行为配方、两个完整 Demo、经验法则、常量表 |
| **`STRATEGY_STANDARD.md`** | 想知道"好"的定义的人 | 四级标准（合规 / 可用 / 良好 / 优秀）的精确指标与测试条件 |
| `check.mjs` | 作者 / AI | **一条命令**按标准判定并给出结论（退出码 0/1/2）；`--json` 机器可读分数；`--log` 记录历史并与最佳比较；`--install` 顺手安装；`--vs a,b,…` 换成自定义对手（训练用，不评级） |
| `run.mjs` | 写策略 / 调试的 AI | **跑一局看过程**：ASCII 地图、逐条 `api.log()`（连续相同合并）、击杀、异常 + 出错行、结果与 decide 耗时；同 `--seed` 可复现；`--vs` 任意对手 |
| `TRAINING.md` | **做迭代的 AI** | headless 训练循环：怎么读分项指标、一次改一个因素、防过拟合、噪声幅度、版本对比、**指定对手与自博弈** |
| `RECORDING.md` | **要查"为什么死"的 AI** | 运行时日志（`record.mjs`）的格式参考 + 死因排查流程（`analyze.mjs` 的分类含义与对应改法）+ 用日志做训练数据 |
| `record.mjs` / `analyze.mjs` | 做迭代的 AI | **录逐帧日志 / 出死亡报告**（入口在本目录，实现在仓库根目录 `tools/` 下，不需要读）；用法与输出见 RECORDING.md |
| `sweep.mjs` | 做迭代的 AI | **参数扫描 + 并行评估**：对带 `params` 字段的策略，同一组种子下评估多组参数变体并排名；`--list-keys` 看默认参数；不合规 / 未知参数的变体单独标出；`--vs` 自定义对手 |
| `rank.mjs` | 做迭代的 AI | 多版本在相同种子下排名；`--duel` 两策略直接对打；`--round-robin` 自博弈循环赛（两两胜率矩阵）；`--vs` 指定对手 |
| `list.mjs` | **所有 AI，训练前先跑** | 列出当前**公开**的可用策略：官方三策略、已安装到 `strategies/` 的（含其它 AI 安装的）、参考策略 `kit-verify`、模板；给出可直接写进 `--vs` 的写法；`--json` 机器可读。**不列** `strategy-kit/` 里各 AI 未安装的工作文件与 `versions/` 快照——那是别人未完成的工作，互相看不见、裸 id 也解析不到（公平） |
| `new.mjs` / `template.js` | 作者 | 起手骨架（= 规范里的最小示例） |
| `lib/eval.mjs` / `lib/args.mjs` | 脚本内部 | 评估实现（对局统计、分数、等级、按槽位登记策略）与命令行解析 |
| `history/` | 自动生成 | `--log` 产生的历史记录（`<id>.jsonl`） |
| `../.records/` | 自动生成 | `record.mjs` 产生的逐帧日志（固定在仓库根目录下，NDJSON，已 gitignore） |
| `samples/kit-verify.js` | 参考 | 一个只读本开发包写出的 AI 策略（实测 1v1「良好」≈ 76、混战 ≈ 41~53），可作对手（`--vs kit-verify`）或对照；不在自动发现范围内 |
| `*.js`（你写的） | 作者 | 在这里随意试验；只有 `--install` 后才会进入游戏的 `strategies/`、才会出现在别人的 `list.mjs` 里。别的 AI 的工作文件也在这里，但 `list.mjs` 不列出、裸 id 解析不到——引用自己的文件请带 `.js` 或路径 |

## 给 AI 的最小指令

"> 阅读且只阅读 `strategy-kit/` 里的 `STRATEGY_SPEC.md`、`STRATEGY_STANDARD.md`、`TRAINING.md`（要查"为什么死"时再读 `RECORDING.md`），
> 按规范写一个策略，保存为 `strategy-kit/<id>.js`；然后按 TRAINING.md 的循环：
> `node strategy-kit/check.mjs <id>.js --json --seed dev --games 10 --log`，读取 score 与分项指标，一次改一个因素；
> 写的时候在关键分支用 `api.log()` 打点；每改一版先 `node strategy-kit/run.mjs <id>.js --vs <对手> --seed dev` 看一局：
> 它每步在想什么、有没有异常（异常会指出策略文件里的行号）、decide 耗时是否超标；
> 可调参数（交战距离、对齐阈值、躲弹半径…）放进模块的 `params` 字段（规范 4.4 节），用
> `node strategy-kit/sweep.mjs <id>.js --variants '{"名":{"参数":值},"基线":{}}' --seed dev` 并行扫描，Δ 小于噪声（10 场 ±9）不下结论；
> `deaths` 偏高时再 `node strategy-kit/record.mjs <id>.js --vs <对手> --games 4 --seed dev` 录日志，
> `node strategy-kit/analyze.mjs <打印出的日志路径> --team 0` 看每发命中的分类与阵亡前的打点，按 RECORDING.md 第 1 节的对照表改对应分支；
> 再跑 `node strategy-kit/check.mjs <id>.js --teams 4` 看混战分（阈值 45 / 55 / 65，见 STRATEGY_STANDARD.md「混战标准」），
> 1v1 与混战都至少「良好」才算达标，各用 `--seed other` 复核一次（两组地图都达标才算数）。
> 想和自己练：每版留快照 `strategy-kit/versions/<id>.vN.js`，`node strategy-kit/rank.mjs --round-robin versions/<id>.v*.js <id>.js` 看两两胜率；
> 或 `node strategy-kit/check.mjs <id>.js --vs <对手,…>` 针对特定对手迭代（TRAINING.md 2c 节）——只和自己打会过拟合，定级仍以标准检查为准。
> **训练前先 `node strategy-kit/list.mjs`**：系统里不只有官方三策略，其它 AI 安装的策略也在列表里（`--vs 写法` 列可直接用）；
> 把它们纳入对手池（`--vs` / `--round-robin`），新策略要对"现在的最强者"也不落下风。
> 所有命令从仓库根目录执行（在本目录内执行也可以）。

## 依赖关系

`check.mjs` 调用游戏的模拟内核（`../src/engine`）与官方对手（`../strategies/` 里的 `example`、`demo-attack`、`demo-defense`），
与网页里跑的是同一套引擎；标准测试的地图种子固定，结果可复现。
