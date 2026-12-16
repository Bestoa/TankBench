# 运行时日志：录制与分析（record.mjs / analyze.mjs）

`check.mjs` 的分数告诉你**哪个环节弱**（命中率低 / 超时多 / 阵亡多）；这里告诉你**哪一秒、哪个决策错了**。
只想快速看一局的过程（地图、你的 `api.log()` 打点、击杀、异常出错行）：用 `run.mjs`，不用读本文；
需要逐帧真值和死因分类时才用下面两条命令，不需要浏览器：

```bash
node strategy-kit/record.mjs mybot.js --vs demo-attack --games 4 --seed dev     # 录 4 场 → .records/<候选>-vs-<对手>-t2-dev-<时间>.ndjson
node strategy-kit/analyze.mjs .records/xxx.ndjson --team 0                        # 死亡报告：每发命中的原因分类 + 结论 + 逐帧
```

日志记录的是**引擎真值 + 策略的输入 `obs` + 策略的输出 `cmd` + 全部事件**，同 `--seed` 同策略文件可完整复现。
两个入口都在本目录（`strategy-kit/record.mjs` / `strategy-kit/analyze.mjs`，实现在仓库根目录 `tools/` 下，不需要读）。
命令从仓库根目录执行；在本目录内执行也可以——策略文件按"当前目录 → `strategy-kit/` → `strategies/`"解析，
日志固定写到仓库根目录的 `.records/`（已 gitignore），`record` 结束时会打印完整路径，直接喂给 `analyze`。
**你只需要本文件**：下面第 1 节是怎么查死因，第 2~4 节是日志格式与两个脚本的选项。

---

## 1. 死因排查流程（给 AI）

**Step 1 — 跑 analyze，读三行**：每回合的 `结论：…`、`优先排查：…`、最底部 `汇总：…`。

```text
第 1 回合（第 3 场）  队伍 0：阵亡 t=23.65  位置 (12.811, 19.6)  击杀者 队伍1（进攻演示·突袭者）
  本回合本队开火 5 发、命中 3 发；被命中 5 发
  受击明细：
    #    t     hp  射手   弹#   飞行s  发射距离  射手可见  炮弹可见s(帧)  听到枪声  躲避%(窗口)  躲闪提前s  被挡  贴墙  分类
    1   18.20    78  队1  #  1    0.10       2.1   是        0.00 ( 0/ 2)       是     10%(前1s )      0.07   0.00     2  距离太近来不及
    …
  行为时间线（label 变化，最后 21 次）：0.0s 搜索 → 18.1s 进攻 → 18.1s 躲避 → 18.2s 进攻 → …
  结论：距离太近来不及×5
   • 近距离（<4 格）被命中，炮弹 0.3s 内到达，怎么转都来不及 → 拉开交战距离（demo-attack 保持 2.5~6 格）；被贴近时先侧移/倒车再还击
```

**Step 2 — 按"分类"去对应的地方查**。分类是启发式，按下面的顺序取第一个满足的（"命中前 1s"= 命中时刻往前 1 秒的采样帧）：

| 分类 | 判定依据 | 去哪里改 |
| --- | --- | --- |
| **策略异常停车** | 命中前 1s 内 `decide` 抛过异常（帧里 `er` 在涨），或累计已超 60 次（引擎不再调用 `decide`），且 `th=tn=0` 的帧 > 50% | `event.error` 的 `message`；先修异常（`check.mjs` 的 `exceptions` 必须为 0），其他都免谈 |
| **被墙卡住** | 命中前 1s `blk`（被墙阻挡程度）均值 > 0.5 | 导航卡住的处理：`api.steerTo` 自带倒车逻辑，检查是否被自己的分支覆盖；贴墙时先离墙再躲 |
| **看见但静止** | 命中前 1s 内 `th=0 且 tn=0` 的帧 > 80% | 开火分支是否只给了 `aim/fire` 没给移动（边打边动）；进驻 / 等待分支是否把车停死 |
| **距离太近来不及** | 发射时距射手 < 4 格（炮弹 14 格/s，< 0.3s 就到） | 交战距离控制；被贴近（< 2.5 格）时先侧移 / 倒车再还击 |
| 无法判断 | 日志 `obs` 模式不是 `full`（默认就是 `full`，一般不会出现） | 用 `--obs full` 重录 |
| **炮弹未进入感知** | 炮弹在本队 `obs.bullets` 里出现 < 0.25s，且距离 ≥ 4 格 | 射程 22 格 > 感知 13 格，远距离冷枪躲不了：少停留、贴掩体、保持横向移动；听到枪声（`obs.sounds`）就该机动 |
| **看见但没躲** | 炮弹可见 ≥ 0.25s，窗口内既无含"躲"的 label，也无"转向 > 0.4 rad 且位移 > 0.5 格" | `api.dodge` 是否在 `decide` 最高优先级；`threats` 的 `radius`(0.9) / `horizon`(0.75) 是否太保守 |
| **躲晚了** | 首次躲闪距命中 < 0.35s | `horizon` 0.75 → 1.0~1.2；看到弹道指向自己附近就先动，别等威胁判定成立 |
| **躲了没躲开** | 有躲闪动作仍被命中（距离 ≥ 4、提前 ≥ 0.35s） | 转向 2.8 rad/s、加速 10 格/s² 不够快：往**垂直弹道**方向躲；背对弹道时倒车；边转边加速 |

**Step 3 — 看逐帧窗口确认**（默认打印致死一击前 1s；`--all-hits` 每发都打印，`--window` 调长度）：

```text
  ── 命中 #5（t=18.30，距离太近来不及）前 0.6s 逐帧 ──  炮弹 #10 于 t=18.13 从 (14.32, 19.42) 发射，发射时距本队 3.0 格
      t    hp  label      th    tn     v   blk   h°  #en  #bl  本弹距离  弹来向°
     17.73    12  进攻         0.00   0.00    0.0   0.00   -99     1     0       -     -      ← 看得见敌人（#en=1）却 th=tn=0
     18.13    12  进攻         0.00   0.00    0.0   0.00   -99     1     0       2.7   -95      ← 炮弹已出膛，本队 obs 里还没有它
     18.18    12  躲避         0.15   1.00    0.5   0.00   -91     1     1       2.0   -103     ← 0.05s 后才看见并开始躲，来不及
```

列的含义：`th/tn` = 策略给的油门 / 转向；`v` 车速；`blk` 被墙阻挡程度；`h°` 车头方向；`#en/#bl` 本队看到的敌人数 / 炮弹数；`本弹距离` 这颗炮弹离本队多远；`弹来向°` 炮弹相对车头的方位（0 = 正前，±180 = 正后）。

**Step 4 — 改一处，再验证**：`check.mjs` 看 `deaths` 是否下降；`record` + `analyze` 复核分类是否变化。一次只改一个因素（同 TRAINING.md）。

### 读报告时的几个要点

- **"躲避%"依赖 label 含"躲"**。写策略时把躲弹分支的 `debug.label` 标成含"躲"字（如 `躲避`，规范第 5.3 节与检查清单都有这条）；没标的策略 analyze 会退回用"转向 + 位移"判断，但不如标签准。
- **`obs` 里的敌人位置含传感器噪声**（±0.12 格），这是策略拿到的值，不是真值；真值在 `tanks[]` 的 `x/y`。分析"它为什么这么决策"看 `obs`，分析"它实际在哪"看真值。
- **炮弹射程 22 格 > 感知 13 格**，所以远距离冷枪在 `obs.bullets` 里最多只会出现 0.93s；这是规则，不是 bug。
- 采样 20 Hz 时两帧之间 0.05s；要看更细用 `--hz 60`（每个模拟步都记）。事件不受采样影响。

---

## 2. 日志格式（NDJSON，每行一个 JSON 对象）

文件按时间顺序写入；每行都有 `type`：`meta` → (`round` → `frame`* → `event`*)* → `game`。

### `meta` — 整个文件一条

| 字段 | 含义 |
| --- | --- |
| `version` | 格式版本（当前 2：炮弹有 id） |
| `hz` / `every` | 采样频率 / 每几步记一帧（60 Hz 模拟） |
| `obs` | `full` / `summary` / `none`，决定 `frame.tanks[].obs` 的内容 |
| `teams` / `rounds` / `games` / `seed` | 对局设置；第 g 场的实际种子是 `${seed}-${g}` |
| `config` | 引擎参数整份快照：`tank`（radius 0.4、maxSpeed 3.4、accel 10、turnRate 2.8、fireCooldown 0.8、damage 22…）、`bullet`（speed 14、life 1.6）、`sensor`（range 13、noise 0.12）、`round`（timeLimit 180）、`map`、`zone`（锁圈 hold/stepEvery/ramp/steps/minR/dps；半径是时间的确定函数，不逐帧记录） |
| `strategies[]` | `{role: candidate\|opponent, id, name, file, params}`；`params` 是本局实际用的参数表（策略模块的 `params` 字段，见规范 4.4 节），复现时照抄 |

### `round` — 每回合开始一条

| 字段 | 含义 |
| --- | --- |
| `g` / `r` | 第几场（0 起）/ 第几回合（1 起） |
| `mapSeed` | 地图种子（`<seed>-<g>#<r>`） |
| `w` / `h` | 竞技场格数（2 队 32×32，每多 1 队 +2，最大 44×44） |
| `cells` | 长度 `w*h` 的字符串，行主序，索引 `y*w+x`：`0` 空 `1` 砖 `2` 钢 |
| `tanks[]` | `{id, team, strategy, x, y, h}` 出生点、车头方向（弧度） |

墙体随时间变化：把 `event` 里 `t ≤ 时刻` 的 `wallBreak`（`x,y` 为格坐标）对应格清空即可。砖的初始 HP 见 `meta.config.map.brickHp`。

### `frame` — 每 `1/hz` 秒一条

| 字段 | 含义 |
| --- | --- |
| `t` | 战斗时间（秒，开打后计；倒计时期间恒为 0） |
| `g` / `r` / `st` | 场 / 回合 / 世界状态 `countdown` `running` `over`（分析时只用 `running`） |
| `tanks[]` | 每辆车一行，见下表 |
| `bullets[]` | 场上全部炮弹真值：`[id, x, y, vx, vy, team, owner]` |

`tanks[]` 每项：

| 字段 | 含义 |
| --- | --- |
| `id` / `team` | 坦克 id（事件里 `owner` / `byId` / `id` 指它）/ 队伍 |
| `x` `y` `h` `tu` `v` | 真值：位置、车头方向、炮塔方向、车速（格/s，倒车为负） |
| `hp` `cd` `alive` | 血量、开火冷却剩余（秒）、是否存活 |
| `blk` | 上一帧被墙阻挡的程度 0~1（> 0.5 基本就是顶着墙） |
| `sh` `hi` `er` | 本回合累计：发射数、命中数、`decide` 抛异常次数 |
| `cmd` | 策略这一步的输出：`{th 油门 -1~1, tn 转向 -1~1, aim 炮塔目标角, fire 0/1, label 意图标签, moveTo {x,y}, target {x,y}}`；倒计时期间为 `null` |
| `obs` | 策略这一步的输入（见下）；`--obs none` 时没有 |

`obs`（`--obs full`）：

| 字段 | 含义 |
| --- | --- |
| `en[]` | 看得见的敌人（有视线、13 格内）：`{id, team, x, y, vx, vy, h, tu, hp, dist}`，**位置含噪声** |
| `bl[]` | 感知到的敌方炮弹（不需要视线）：`{x, y, vx, vy, team, dist}`，无噪声 |
| `snd[]` | 听到的枪声（24 格内，保留 2.5s）：`{a 方向角, d 距离, t 开火时刻}` |
| `hit` | 最近一次被打：`{byTeam, t}` 或 `null` |

`--obs summary` 时 `obs` 退化为 `{en: 数量, bl: 数量, snd: 数量}`，analyze 无法判断可见性。

### `event` — 引擎事件，全部记录，不受采样影响

`{type: "event", g, ev: {…}}`，`ev.t` 为战斗时间（秒）。

| `ev.type` | 字段 | 何时 |
| --- | --- | --- |
| `battleStart` | — | 倒计时结束 |
| `fire` | `team owner bid x y angle` | 开火；`x,y` 炮口位置，`bid` 炮弹 id |
| `hit` | `team id byTeam byId bid x y damage hp` | 炮弹命中坦克；`team/id` 是**受害者**，`hp` 是打完后的血量 |
| `wallHit` | `team owner bid x y cx cy cell broke` | 炮弹撞墙；`cx,cy` 格坐标，`cell` 1 砖 2 钢，`broke` 是否击破 |
| `wallBreak` | `x y`（格坐标） | 砖被击破 |
| `kill` | `cause killerTeam killerName killerStrategy victimTeam victimName victimStrategy x y` | 坦克阵亡；`x,y` 阵亡位置；`cause: 'zone'` 表示锁圈圈外耗血致死（此时 `killerTeam` 为 null） |
| `error` | `team strategy message stack` | 策略抛异常（有 `stack`）或 cmd / api 参数含非有限数的警告（`stack` 为空）。引擎每车每 3 秒最多记 1 条；抛异常的真实次数看帧里的 `er` |
| `log` | `team message` | 策略调用 `api.log()` |
| `roundEnd` | `winner reason round scores[]`；超时时另有 `judged[]`（各方判定值 = 血量比 × 参与度系数）与 `hits[]`（本回合各方命中坦克次数） | 回合结束；`winner` 为 `null` 表示平局 |
| `matchStart` / `matchEnd` | `standings scores kills` | 一场开始 / 结束 |

### `game` — 每场一条

`{g, seed, scores[], kills[], teams[]: {shots, hits, kills, deaths, wallHits, errors}, finished}`。

---

## 3. `strategy-kit/record.mjs` 选项

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `<策略文件或 id>` | 必填 | 候选策略，固定为红队（队伍 0）；可写 `mybot.js`（当前目录 / `strategy-kit/`）或 `strategies/` 里的 id |
| `--vs <x>` | `example` | 对手，解析规则同上（也可以是 `samples/kit-verify`）；`--teams > 2` 时其余队伍都用它。同一个文件可以和自己打（各队大脑独立，id 相同也互不覆盖） |
| `--teams N` | 2 | 阵营数 2~8 |
| `--rounds N` | 1 | 每场回合数 |
| `--games N` | 1 | 场数；第 g 场种子 `${seed}-${g}` |
| `--seed S` | `record` | 种子基串；同种子 + 同策略文件 = 可复现 |
| `--hz N` | 20 | 采样频率 1~60（每 `round(60/N)` 步一帧） |
| `--obs full\|summary\|none` | `full` | 策略看到的内容记多少 |
| `--out <path>` | `<仓库根>/.records/<自动名>.ndjson` | 给已存在的目录则自动命名；`-` 输出 stdout（进度走 stderr） |

退出码：0 成功 / 1 策略有异常 / 2 无法加载。体积参考：2 车 1 回合 @20 Hz full ≈ 450 KB；@60 Hz 约 3 倍。

## 4. `strategy-kit/analyze.mjs` 选项

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `<ndjson>` | 必填 | 日志文件（`record` 结束时打印的路径） |
| `--team N\|all` | `0` | 分析哪一队；`all` 每队各一份报告 |
| `--round R` | 全部 | 只看第 R 回合（跨场同编号） |
| `--window S` | `1.0` | 致死一击前逐帧打印多少秒；`0` 不打印（分类始终基于命中前 1s） |
| `--all-hits` | 关 | 每一发命中都打印逐帧 |
| `--json` | 关 | 机器可读：`{file, hz, obs, reports[]: {team, strategy, rounds[]: {g, r, died, kill, myShots, myHits, hits[]: {t, hp, byTeam, bid, fire, flight, distAtFire, shooterVisible, bullet{seenFrames, framesInFlight, seenFor, heardShot}, pre{…}, react{…}, wallsNear, cat, catName, hint}}, timeline[], verdict[]}, summary{rounds, deaths, hitsTaken, byCategory}}}` |

## 5. jq 速查

```bash
F=.records/xxx.ndjson
jq -c 'select(.type=="event" and .ev.type=="hit" and .ev.team==0) | [.ev.t, .ev.hp, .ev.byTeam]' $F   # 红队每次被打：时间 / 剩余血 / 射手
jq -c 'select(.type=="frame" and .r==1 and .t>=10 and .t<11) | .tanks[0].cmd' $F                    # 第 1 回合 10~11 秒红队的决策序列
jq -c 'select(.type=="event" and .ev.type=="fire") | .ev.team' $F | sort | uniq -c                 # 每队开火次数
jq -c 'select(.type=="frame") | .tanks[0] | select(.cmd.label=="躲避") | .t' $F                     # 红队处于"躲避"的时刻
jq -r 'select(.type=="round") | .cells' $F | head -1 | wc -c                                          # 地图字符串长度 = w*h+1
```

## 6. 用日志做训练数据

- **模仿学习 / 行为克隆**：`frame.tanks[i].obs`（策略输入）→ `frame.tanks[i].cmd`（策略输出）就是现成样本对；用 `--hz 60` 取全量。
- **强化学习**：reward 离线从事件算，不用改引擎。例：本队 `hit` +1、被打 `hit` −1、`kill` +5、阵亡 −5、`roundEnd.winner` ±10；按 `ev.t` 对齐到帧。
- **注意**：`obs.en` 含噪声（训练输入应用 `obs`，不是真值）；`walls` 用 `round.cells` + `wallBreak` 重建；同 `seed` 可复现，适合做可重复的评估集。
