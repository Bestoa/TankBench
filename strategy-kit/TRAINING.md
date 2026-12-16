# 在 headless 下训练、打分、自我提升（给 AI 的迭代指南）

整个循环不需要浏览器、不需要 GPU、不需要人盯着：**你（AI）是优化器，引擎是评估器**。

```
   ┌─────────────────┐     ┌──────────────────┐     ┌──────────────────────┐
   │ 修改策略代码      │ ──▶ │ check.mjs --json  │ ──▶ │ 读 score / 分项指标    │
   │ （一个明确的假设） │     │ 10~20 场，约 5~12s │     │ 与历史最佳比较、决定保留 │
   └─────────────────┘     └──────────────────┘     └──────────┬───────────┘
             ▲                                                  │
             └────────────── 下一轮：针对最弱的指标 ◀────────────┘
```

## 1. 一次评估

```bash
node check.mjs mybot.js --json --seed dev --games 10 --log     # 迭代用：快、固定种子、记录历史
node check.mjs mybot.js                                          # 定级用：标准种子、20 场、人类可读
```

`--json` 输出（字段）：

| 字段 | 含义 |
| --- | --- |
| `score` | **0~100，越大越好**：`0.4×对示例胜率 + 0.3×对进攻 + 0.3×对防守`，平局记半胜；不合规或异常时为 0 |
| `level` / `levelName` | 0 不合规 / 1 可用 / 2 良好 / 3 优秀（阈值见 `STRATEGY_STANDARD.md`） |
| `compliant` / `problems` | L0 是否通过；未通过的原因 |
| `results.<对手>.wins/draws/losses` | 场次结果 |
| `results.<对手>.winRate` | (胜 + 0.5×平) / 场次 |
| `results.<对手>.accuracy` | 命中率 = 命中坦克的炮弹 / 发射的炮弹（打墙、打空不算）；仅作诊断，不是标准指标 |
| `exceptionCount` / `exceptions` | `decide()` 真实异常次数 / 战报记录条数（每 3 秒最多 1 条） |
| `results.<对手>.timeouts` / `rounds` | 超时回合数 / 总回合数（多 → 找不到人或太保守） |
| `results.<对手>.kills` / `deaths` | 击杀 / 阵亡 |
| `exceptions` | 策略异常次数（必须为 0） |
| `errorSamples` | 最多 3 条错误样例（去重），**带策略文件里的出错行**（`消息 @ decide (…/mybot.js:42:11)`）；cmd 或 api 参数含 NaN 的警告也在其中 |
| `decideMs` | `{calls, avgMs, maxMs}`：候选策略每次 `decide()` 的耗时；`maxMs > 2` 页面里会拖慢帧率（减少每步寻路 / 遍历） |
| `history`（`--log`） | `{count, best, delta, isBest}`：同种子同场次下的历史最佳与本次差值 |
| `reached` | 是否达到 `--level` 指定的目标（退出码同步：0 达到 / 1 未达到 / 2 无法加载） |
| `teams` | 2 = 1v1（默认）；4 = 混战标准（见下） |
| `melee`（`--teams 4`） | `{rounds, wins, draws, losses, winRate, top2Rate, survivalRate, avgRank, kills, deaths, shots, hits, accuracy, timeouts, timeoutRate, score, perGame[], …}`；此时 `score = 100×(4−avgRank)/3`，`results = {melee}` |

一行取出分数：`node check.mjs mybot.js --json | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).score))"`

## 2. 迭代循环（建议每个 AI 会话都这样做）

1. **基线**：先跑一次 `--json --seed dev --games 10 --log`，记下 `score`。
2. **一局一局看过程**：每改一版先 `node strategy-kit/run.mjs <id>.js --vs demo-attack --seed dev`——地图、你的 `api.log()` 打点、击杀、异常（含出错行）、decide 耗时、**打转秒数**，几十秒内知道它是不是按你的意图在跑；有异常先修异常。打转 ≥ 2 秒会被标 ⚠：通常是 `navigate`/`roam` 的目标每帧都在换（`obs.enemies[0]` 在两个敌人间跳、枪声此起彼伏）或目标不可达——让目标稳定 ≥ 0.5 秒，用 `navigate` 返回的 `timedOut`/`unreachable` 拉黑走不通的点。
3. **一次只改一个因素，并写明假设**。把可调参数放进策略的 `params` 字段（规范 4.4 节）后，用
   `node strategy-kit/sweep.mjs mybot.js --variants '{"基线":{}, "a":{"orbitDist":6}, "b":{"orbitDist":8}}' --seed dev --games 10`
   在**同一组地图**上并行评估多组取值，按 score 排名并给出相对基线的 Δ——比手改文件再 `rank.mjs` 快得多，也不会被地图差异干扰。例如：
   - `accuracy` 低 → 收紧/放宽对齐阈值、缩短交战距离、只在目标慢速时开火；
   - `timeouts` 多 → 搜索逻辑（`api.roam` 的 `memory`/`breakWalls`、循声）；
   - 对 `demo-defense` 差 → 它会横向机动，试试更近的交战距离或等待其停下来再开火；
   - `deaths` 高 → 躲弹参数（`api.dodge` 的 `radius/horizon`）、更多横向移动、掩体。
4. **每轮评估并比较**：`delta ≥ 噪声` 才算提升（见第 3 节）；没有提升就回退这次改动。
5. **防过拟合**：迭代用 `--seed dev`，每 5~10 轮用 `--seed holdout` 复核一次；两套种子都提升才算真提升。**不要针对具体地图硬编码。**
6. **版本管理**：保留 `versions/mybot.v3.js` 这样的快照，用 `rank.mjs` 在**同一组种子**下横向比较：
   ```bash
   node rank.mjs versions/mybot.v3.js versions/mybot.v4.js mybot.js --seed dev --games 20
   node rank.mjs --duel versions/mybot.v3.js mybot.js --games 20        # 直接对打确认
   ```
7. **定级**：觉得稳定后用默认标准种子跑 `node check.mjs mybot.js`；达到目标再 `--install`。
8. **停止条件**：连续 5 轮无提升，或已达到「优秀」。

### 2b. 第二个目标：4 方混战（`--teams 4`）

1v1 分只说明单挑能力。页面默认是 4 方混战，规则不同（地图 36×36、出生点四等分、超时按存活坦克平均血量判胜）、对手行为也不同（官方策略的"残局"条件 `aliveTeams ≤ 2` 在 1v1 里恒成立，混战里才是真残局）。实测：一个 1v1「优秀」的 AI 策略在混战里只有 41 / 38 分，**低于示例（40）和进攻 Demo（48）**——击杀多但死得早。

```bash
node strategy-kit/check.mjs mybot.js --teams 4 --json --seed dev --games 20 --log    # 混战分 = 100×(4−平均名次)/3，随机 ≈ 50
node strategy-kit/sweep.mjs mybot.js --teams 4 --variants '{"基线":{},"保守":{"noDodgeDist":3}}' --seed dev
```

阈值：可用 ≥ 45、良好 ≥ 55、优秀 ≥ 65（官方基线 example ≈ 40、demo-attack ≈ 48、demo-defense ≈ 67）。两个模式各自记录历史（`teams` 字段），**两边都过「良好」才算真正的良好**。混战里常见的问题：目标选择（`nearest(enemies)` 未必该打）、多方向来袭只躲得了一颗、循声走进别人的战场、"不让别人互耗"地到处追人。调试仍用 `run.mjs --teams 4` / `record.mjs --teams 4` + `analyze.mjs`。

**锁圈**：回合 180 s；40 s 后圈每 10 s 向中心收一步（160 s 收到半径 5 格），圈外每秒掉 6 血。死亡报告里"击杀者：锁圈"表示圈外耗血致死——用 `api.zoneAvoid`（官方策略都是一行接入的）；`obs.zone.nextT` 是下一步开始时刻，提前 8 秒动身；固守边缘死角的打法在锁圈下必败（`api.defensiveSpot` 已优先选圈心附近的阵地）。

## 3. 噪声有多大（决定"差多少才算提升"）

score 的统计涨落（1 个标准差）大约是：

| 每个对手场次 | 10 | 20 | 40 |
| --- | --- | --- | --- |
| 1v1 score 涨落 | ±9 分 | ±6 分 | ±4.5 分 |
| 混战 score 涨落（`--teams 4`） | ±5 分 | ±3~4 分 | ±2.5 分 |

同一种子下两个版本的差值 < 这些数字，基本是噪声；要可靠区分，用 `--games 40` 或换两组种子复核。

## 4. 耗时预算

| 命令 | 耗时 |
| --- | --- |
| `check.mjs --quick` | ≈ 2 s |
| `check.mjs --games 10` | ≈ 5 s |
| `check.mjs`（默认 20 场） | ≈ 10 s |
| `check.mjs --games 40` | ≈ 20 s |

（回合虽放宽到 180 s，但锁圈让对局平均 50~60 s 就结束，评估耗时和以前一样。）

100 轮 10 场迭代约 10 分钟——足够一个 AI 会话完成数十次有假设的实验。

## 5. 红线

- `exceptions` 必须为 0；它包括抛异常**和**"cmd / api 参数含非有限数、rng 区间写反"的警告——任何一轮出现，先修再谈分数。
- 不合规（`compliant=false`）的版本 `score=0`，不要拿它比较。
- 策略仍然要遵守 `STRATEGY_SPEC.md` 第 4 节（零 import、同步、无禁用项）——`check.mjs` 会静态检查。

## 6. 分数答不出"为什么"时：逐帧日志

`score` 和分项指标只告诉你**哪个环节**弱，不告诉你**哪一秒、哪个决策**错了。两条命令看过程（格式与流程详见 [RECORDING.md](RECORDING.md)）：

```bash
node strategy-kit/record.mjs mybot.js --vs demo-attack --games 4 --seed dev     # 录 → .records/mybot-vs-demo-attack-…ndjson
node strategy-kit/analyze.mjs .records/mybot-vs-demo-attack-….ndjson --team 0    # 死亡报告
```

`analyze` 对每一发命中给出：谁打的、从多远、炮弹飞了多久、本队是否看见、有没有躲、**为什么没躲开**（分类：策略异常停车 / 被墙卡住 / 看见但静止 / 距离太近来不及 / 炮弹未进入感知 / 看见但没躲 / 躲晚了 / 躲了没躲开），每回合一个结论，最底下一句 `优先排查：…`。把它和 `deaths` 放在一起看：

- `deaths` 高 → 先跑 analyze，按分类去对应分支改（分类 → 改法的对照表在 RECORDING.md 第 1 节），别凭分数猜。
- 命中率低 → 把 `fire` 与随后的 `hit` / `wallHit` 配对：`wallHit` 多是**被墙挡**（预判前先查 `hasLineOfSight`），都没有是**打空**（收紧对齐阈值）。
- 超时多 → 看 `roundEnd` 前最后几秒的 `cmd.label` 时间线，是找不到人（一直"搜索"）还是找到了不打。
- 生成训练数据：`frame.tanks[i].obs`（策略输入）→ `frame.tanks[i].cmd`（策略输出）就是现成的模仿学习样本；reward 可离线从 `hit` / `kill` / `roundEnd` 事件计算，不用改引擎。
