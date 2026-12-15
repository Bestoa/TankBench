#!/usr/bin/env node
// 运行时记录器的 kit 入口：参数原样转给仓库根目录的实现 ../tools/record.mjs（不需要读它）。
// 用法与日志格式见同目录 RECORDING.md。例：
//   node strategy-kit/record.mjs mybot.js --vs demo-attack --games 4 --seed dev      # 从仓库根目录执行
//   node record.mjs mybot.js --vs demo-attack                                        # 在 strategy-kit/ 里执行也可以
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const tool = fileURLToPath(new URL('../tools/record.mjs', import.meta.url));
const r = spawnSync(process.execPath, [tool, ...process.argv.slice(2)], { stdio: 'inherit' });
process.exit(r.status ?? 1);
