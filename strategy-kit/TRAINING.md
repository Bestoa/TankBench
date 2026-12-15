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
| `history`（`--log`） | `{count, best, delta, isBest}`：同种子同场次下的历史最佳与本次差值 |
| `reached` | 是否达到 `--level` 指定的目标（退出码同步：0 达到 / 1 未达到 / 2 无法加载） |

一行取出分数：`node check.mjs mybot.js --json | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).score))"`

## 2. 迭代循环（建议每个 AI 会话都这样做）

1. **基线**：先跑一次 `--json --seed dev --games 10 --log`，记下 `score`。
2. **一次只改一个因素，并写明假设**。例如：
   - `accuracy` 低 → 收紧/放宽对齐阈值、缩短交战距离、只在目标慢速时开火；
   - `timeouts` 多 → 搜索逻辑（`api.roam` 的 `memory`/`breakWalls`、循声）；
   - 对 `demo-defense` 差 → 它会横向机动，试试更近的交战距离或等待其停下来再开火；
   - `deaths` 高 → 躲弹参数（`api.dodge` 的 `radius/horizon`）、更多横向移动、掩体。
3. **每轮评估并比较**：`delta ≥ 噪声` 才算提升（见第 3 节）；没有提升就回退这次改动。
4. **防过拟合**：迭代用 `--seed dev`，每 5~10 轮用 `--seed holdout` 复核一次；两套种子都提升才算真提升。**不要针对具体地图硬编码。**
5. **版本管理**：保留 `versions/mybot.v3.js` 这样的快照，用 `rank.mjs` 在**同一组种子**下横向比较：
   ```bash
   node rank.mjs versions/mybot.v3.js versions/mybot.v4.js mybot.js --seed dev --games 20
   node rank.mjs --duel versions/mybot.v3.js mybot.js --games 20        # 直接对打确认
   ```
6. **定级**：觉得稳定后用默认标准种子跑 `node check.mjs mybot.js`；达到目标再 `--install`。
7. **停止条件**：连续 5 轮无提升，或已达到「优秀」。

## 3. 噪声有多大（决定"差多少才算提升"）

score 的统计涨落（1 个标准差）大约是：

| 每个对手场次 | 10 | 20 | 40 |
| --- | --- | --- | --- |
| score 涨落 | ±9 分 | ±6 分 | ±4.5 分 |

同一种子下两个版本的差值 < 这些数字，基本是噪声；要可靠区分，用 `--games 40` 或换两组种子复核。

## 4. 耗时预算

| 命令 | 耗时 |
| --- | --- |
| `check.mjs --quick` | ≈ 2 s |
| `check.mjs --games 10` | ≈ 6 s |
| `check.mjs`（默认 20 场） | ≈ 6~12 s |
| `check.mjs --games 40` | ≈ 25 s |

100 轮 10 场迭代约 10 分钟——足够一个 AI 会话完成数十次有假设的实验。

## 5. 红线

- `exceptions` 必须为 0；任何一轮出现异常，先修异常再谈分数。
- 不合规（`compliant=false`）的版本 `score=0`，不要拿它比较。
- 策略仍然要遵守 `STRATEGY_SPEC.md` 第 4 节（零 import、同步、无禁用项）——`check.mjs` 会静态检查。

## 6. 分数答不出"为什么"时：逐帧日志

`score` 和分项指标只告诉你**哪个环节**弱，不告诉你**哪一秒、哪个决策**错了。要看过程，用根目录的记录器：

```bash
node tools/record.mjs mybot.js --vs demo-attack --seed dev --hz 20   # → .records/mybot-vs-demo-attack-…ndjson
```

每行一个 JSON：`meta`（引擎参数快照）、`round`（地图 + 出生点）、`frame`（每 1/hz 秒：全部坦克真值、它的 `cmd`、它看到的 `obs`——敌人/炮弹的完整位置与速度）、`event`（`fire` / `hit` / `wallHit` / `wallBreak` / `kill` / `error` / `log`…全部事件不受采样影响）、`game`（比分与累计数据）。同 `--seed` 可完整复现。

典型用法：
- 命中率低：把每次 `fire` 与随后的 `hit` / `wallHit` 配对，看是**被墙挡**（`wallHit` 多 → 预判前先查 `hasLineOfSight`）还是**打空**（都没有 → 收紧对齐阈值）。
- 阵亡高：取被 `hit` 前几帧的 `obs.bl`，看炮弹是否在感知范围内却没触发 `dodge`（躲闪半径/视野问题）还是躲了没躲开（转向太慢）。
- 生成训练数据：`frame.tanks[i].obs`（策略输入）→ `frame.tanks[i].cmd`（策略输出）就是现成的模仿学习样本；reward 可离线从 `hit` / `kill` / `roundEnd` 事件计算，不用改引擎。
