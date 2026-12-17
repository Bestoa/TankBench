# 贡献指南

TankBench 是一个零依赖的纯 Node / 浏览器项目：没有构建步骤、没有第三方包，改完源码直接跑。

## 开发环境

- Node.js ≥ 22（用到内置的 `node:test`、`fetch`、`WebSocket`）
- 支持 WebGPU 的浏览器（Chrome / Edge 113+、Safari 18+、Firefox 141+；不支持时页面自动退回 Canvas2D）

```bash
npm start      # 页面：http://127.0.0.1:8080/
npm test       # 单元测试（约 20 s）+ headless 自检；CI 跑的就是它
```

## 硬规则

1. **测试必须通过才能继续。** 任何改动收尾前跑 `npm test`；修 bug 先补一条能复现它的用例，再修。CI 会在每个 push / PR 上跑 `npm test`。
2. **确定性。** 引擎固定 60 Hz 步长，所有随机性必须来自种子（地图、传感器噪声、各策略自己的 `api.rng`）。不要引入 `Math.random`、`Date.now` 之类影响模拟的调用——策略文件里它们本来就是禁用项。
3. **零依赖、ES Module。** 不加第三方包；Node 脚本用 `.mjs`，浏览器代码用 `.js`。
4. **策略 API 与规范同步。** 修改 `src/engine/strategy_api.js` 的任何能力 → 同步改 `strategies/strategy-api.d.ts` 和 `strategy-kit/STRATEGY_SPEC.md` 第 5 节；修改官方 Demo / 示例 → 运行 `node tools/build-spec.mjs` 把代码同步进规范（测试会检查一致性）。
5. **标准不能悄悄变。** 调整 `strategy-kit/STRATEGY_STANDARD.md` 的阈值、对手或种子，等于让历史分数失效——必须在 PR 里说明，并重测官方基线写回文档。
6. **提交信息用中文**，标题一句话说清"改了什么、为什么"，正文列要点（看 `git log` 的风格）。

## 项目结构速览

| 位置 | 作用 |
| --- | --- |
| `src/engine/` | 纯逻辑模拟（可在 Node 中无头运行）：世界、地图、传感器、策略 API、赛制 |
| `src/render/`、`src/ui/`、`src/main.js` | WebGPU / Canvas2D 渲染、HUD、页面入口 |
| `strategy-kit/` | **给策略作者与 AI 的开发包**：规范、标准、检查/训练/录制工具。设计上自包含——AI 只读这个目录就能写、测、练策略 |
| `strategies/` | 游戏实际加载的策略：官方三策略 + 通过 `check.mjs --install` 安装的 |
| `third-party/` | 第三方策略（各家 AI 训练出的），页面可用但对 kit 不可见；见 [third-party/README.md](third-party/README.md) |
| `tools/` | 仓库级工具：锦标赛、录制/死亡报告实现、静态服务器、页面端到端检查、规范同步 |
| `test/` | `node:test` 单元测试，按源码结构分目录 |

## 提交一个策略

TankBench 的核心用途是**评测 AI 写策略的能力**，所以策略贡献有固定流程：

1. 让 AI（或你自己）**只读 `strategy-kit/`** 写策略，按 [STRATEGY_SPEC.md](strategy-kit/STRATEGY_SPEC.md) 写、按 [TRAINING.md](strategy-kit/TRAINING.md) 练。
2. 用标准检查定级（两种模式都要）：
   ```bash
   node strategy-kit/check.mjs <你的策略>.js --level excellent              # 1v1
   node strategy-kit/check.mjs <���的策略>.js --teams 4 --level excellent    # 4 方混战
   ```
3. 作为**第三方策略**提交到 `third-party/`：一个策略一个文件，文件名 = id = `<AI 名><版本><型号><产出日期 mmdd>`（如 `glmv5-4_1217`、`gptv6-3astra1217`），显示名同样格式；PR 描述里附上两种模式的分数与种子。不要把第三方策略放进 `strategies/` 或 `strategy-kit/`——那样会进入所有 AI 的训练对手池，破坏评测的公平性。
4. 工作文件、版本快照、录制日志不要入库，只提交最终的那一个文件。

想改官方策略（`strategies/demo-*.js`、`example.js`）请先开 issue 讨论：它们是标准测试的固定对手，改动会让所有人的分数不可比。

## 报告问题

- 引擎 / 页面 bug：附上复现步骤、`npm test` 是否通过；页面问题最好附上 `node tools/cdp-check.mjs` 的截图与控制台输出。
- 规范与实现不一致：指出 `STRATEGY_SPEC.md` 的章节和 `strategy_api.js` 的行为差异——这类问题优先级最高。
- 想加新的 API 能力：先说明策略侧的需求（"我想让它做 X"），再讨论签名；别忘了 `.d.ts` 与规范第 5 节。
