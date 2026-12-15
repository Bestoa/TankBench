# strategies/ —— 所有策略都在这里

| 文件 | 说明 |
| --- | --- |
| `demo-attack.js` | 官方 Demo·进攻型「突袭者」 |
| `demo-defense.js` | 官方 Demo·防守型「守望者」 |
| `example.js` | 最小示例，`try-strategy` 的默认对手 |
| `strategy-api.d.ts` | 策略 API 类型声明；策略文件首行加 `/// <reference path="./strategy-api.d.ts" />` 可获得编辑器补全 |
| `manifest.json` | 官方策略清单（仅 `python3 -m http.server` 等无自动发现的静态服务器需要；`npm start` 不用它）

## 添加策略
1. 在 `../strategy-kit/` 里按 `STRATEGY_SPEC.md` 写策略（那是独立的开发包：规范 + 标准 + 一条命令检查）。
2. `node strategy-kit/check.mjs <文件> --install` 达到「可用」后自动复制到这里（**不要覆盖上面的官方文件名**）。
3. `npm start` 后刷新网页即可在下拉框里选到；或在网页「➕ 策略」里直接粘贴代码。
