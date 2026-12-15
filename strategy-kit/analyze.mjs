#!/usr/bin/env node
// 死亡报告的 kit 入口：参数原样转给仓库根目录的实现 ../tools/analyze.mjs（不需要读它）。
// 用法与分类含义见同目录 RECORDING.md。例：
//   node strategy-kit/analyze.mjs .records/xxx.ndjson --team 0          # 从仓库根目录执行
//   node analyze.mjs /abs/path/xxx.ndjson --team 0 --window 0           # 在 strategy-kit/ 里执行也可以
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const tool = fileURLToPath(new URL('../tools/analyze.mjs', import.meta.url));
const r = spawnSync(process.execPath, [tool, ...process.argv.slice(2)], { stdio: 'inherit' });
process.exit(r.status ?? 1);
