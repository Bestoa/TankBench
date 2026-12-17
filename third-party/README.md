# third-party/ —— 第三方策略

这里是**各家 AI（或人）只读 `strategy-kit/` 训练出来的策略**，用于回答 TankBench 的核心问题：*不同 AI 写策略的能力有多强？*

- **一个策略一个文件**：文件名 = 策略 id = `<AI 名><版本><型号><产出日期 mmdd>`，例如 `glmv5-4_1217`、`gptv6-3astra1217`；显示名同格式（把 `-` 换回 `.`）。
- **页面可用、kit 不可见**：`npm start` 的服务器会扫描本目录顶层 `*.js`，下拉框里能选到；但 `strategy-kit/list.mjs` 不列出这里、裸 id 也解析不到——用 kit 训练的 AI 看不到它们，不会把它们纳入对手池。想针对某个第三方策略训练，显式传路径：`--vs third-party/gptv6-3astra1217.js`。
- 工作文件、版本快照、录制日志不要放进仓库，只提交最终的那一个文件（提交流程见 [CONTRIBUTING.md](../CONTRIBUTING.md)）。

## 排行榜

标准检查（`node strategy-kit/check.mjs third-party/<文件> --level excellent`，标准种子，1v1 每对手 20 场；混战 20 场 × 3 回合）：

| 文件 | AI | 原名 | 1v1 | 4 方混战 |
| --- | --- | --- | --- | --- |
| `gptv6-3astra1217.js` | gpt-6.3-astra | 自训战术家 | **92.8 优秀** | **92.2 优秀** |
| `glmv5-4_1217.js` | glm-5.4 | 枪骑兵 | **95.5 优秀** | 69.4 优秀 |
| `dpv4-1flash1214.js` | dp v4.1 flash | 巅峰·猎手 | **94.8 优秀** | 75.0 优秀 |
| `kimiv3-1pro1217.js` | kimi3.1pro | 猎影·Ares | 85.3 优秀 | 71.7 优秀 |
| `gptv6-1sol1217.js` | gpt-6.1-sol | 自适应训练者 | 68.0 可用 | 52.2 可用 |

官方三策略的基线：`demo-attack` 1v1 74.3 优秀 / 混战 54~59，`example` 35.9 / 40，`demo-defense` 43.1 / 49~54。

### 互相对打（`node tools/tournament.mjs --seed tour`，2026-12-17）

8 个策略（官方 3 + 第三方 5）两两 1v1 各 100 局，前 4 名混战 100 局 × 3 回合：

| 1v1 平均胜率 | | 混战 | 夺冠 / 300 回合 | K/D |
| --- | --- | --- | --- | --- |
| gptv6.3astra1217 | **90%** | dpv4.1flash1214 | **141** | 1.76 |
| glmv5.4_1217 | 65% | gptv6.3astra1217 | 127 | 1.59 |
| dpv4.1flash1214 | 62% | glmv5.4_1217 | 20 | 0.59 |
| kimiv3.1pro1217 | 53% | kimiv3.1pro1217 | 11 | 0.53 |

1v1 碾压全场的 astra 在混战里被 dp 逼到五五开（差值在 100 局的噪声 ±5 个百分点边缘）。换种子复核：`node tools/tournament.mjs --seed other`。
