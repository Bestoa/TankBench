#!/usr/bin/env node
// 列出当前所有**公开**的可当对手 / 参考的策略——训练前先看一眼：对手不只官方三策略。
//
// 扫描范围（公平：所有 AI 看到的是同一份公开列表）：
//   strategies/                  已安装（页面下拉框里就是这些）：官方三策略标为「官方」，其余为「已安装」
//   strategy-kit/samples/        参考策略（kit-verify）
//   strategy-kit/template.js     模板
//   命令行里额外给出的文件或目录（目录取其中的 *.js）
// 不扫描 strategy-kit/ 里的其它工作文件与 versions/ 快照：那是各 AI 还没完成的工作，互相看不见、也针对不了。
// third-party/ 也不扫描（第三方策略对 kit 不可见）。
// 用法：node strategy-kit/list.mjs [--json] [额外的文件或目录…]
//   --json   机器可读：[{ id, name, description, params, role, installed, file, ref }]；加载失败的条目为 { file, error }
//   ref      可直接写进 --vs / --duel / --round-robin 的写法（已安装与参考策略用 id，其它用相对路径）
// 退出码：0 完成；2 用法错误
// 把它们纳入训练：node strategy-kit/check.mjs <你的策略> --vs <ref,…>（TRAINING.md 2c 节）。
// 注意：标准分（定级）的对手固定为官方三策略，不随这里的列表变化。
import { readdirSync, existsSync, statSync } from 'node:fs';
import { resolve, dirname, join, relative, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadStrategySpec, OPPONENTS, KIT_DIR, ROOT } from './lib/eval.mjs';
import { parseArgs } from './lib/args.mjs';

const USAGE = '用法: node strategy-kit/list.mjs [--json] [额外的文件或目录…]';
const { opts, files } = parseArgs(process.argv.slice(2), { value: [], bool: ['json'] });
const json = !!opts.json;
if (opts.json !== undefined && opts.json !== true) { console.log(USAGE); process.exit(2); }

/** 一个策略文件 → 条目（加载失败 → { file, error }） */
async function entry(file, role, installed) {
  const abs = resolve(file);
  try {
    const s = await loadStrategySpec(abs, { quiet: true });
    const rel = relative(ROOT, abs);
    const id = basename(abs).replace(/\.js$/, '');
    const ref = installed || role === 'sample' ? id : rel;       // 已安装 / 参考策略可以直接用 id；kit 内文件用相对路径
    return { id: s.id, name: s.name, description: s.description, params: s.params ?? {}, role, installed, file: rel, ref };
  } catch (e) {
    return { file: relative(ROOT, abs), error: (e && e.message) || String(e) };
  }
}
const jsFiles = (dir) => {
  const abs = resolve(dir);
  if (!existsSync(abs)) return [];
  return readdirSync(abs).filter((f) => f.endsWith('.js')).map((f) => join(abs, f));
};

const out = [];
// 1. 已安装：官方在前，其余按 id
const installedFiles = jsFiles(join(ROOT, 'strategies'));
for (const id of OPPONENTS) if (existsSync(join(ROOT, 'strategies', `${id}.js`))) out.push(await entry(join(ROOT, 'strategies', `${id}.js`), 'official', true));
for (const f of installedFiles.filter((f) => !OPPONENTS.includes(basename(f, '.js'))).sort()) out.push(await entry(f, 'user', true));
// 2. 参考策略
for (const f of jsFiles(join(KIT_DIR, 'samples')).sort()) out.push(await entry(f, 'sample', false));
// 3. 模板
if (existsSync(join(KIT_DIR, 'template.js'))) out.push(await entry(join(KIT_DIR, 'template.js'), 'template', false));
// 4. 额外给出的文件 / 目录
for (const a of files) {
  const abs = resolve(a);
  if (existsSync(abs) && statSync(abs).isDirectory()) for (const f of jsFiles(abs).sort()) out.push(await entry(f, 'extra', false));
  else out.push(await entry(abs, 'extra', false));
}

if (json) { console.log(JSON.stringify(out)); process.exit(0); }

const ROLE = { official: '官方', user: '已安装', sample: '参考', template: '模板', extra: '额外' };
const ok = out.filter((e) => !e.error), bad = out.filter((e) => e.error);
const dw = (s) => [...s].reduce((n, ch) => n + (ch.codePointAt(0) > 0x2e7f ? 2 : 1), 0);           // 显示宽度（中文算 2 列）
const pad = (s, width) => s + ' '.repeat(Math.max(0, width - dw(s)));
const col = (key, min) => Math.max(min, ...ok.map((e) => dw(String(e[key]))));
const wid = col('id', 8), wname = col('name', 10), wref = col('ref', 10), wrole = 6;
const nParams = (p) => { const n = Object.keys(p).length; return n ? `${n} 个` : '—'; };
console.log(`可用策略  ${ok.length} 个（已安装 ${ok.filter((e) => e.installed).length} 个）——训练前先看一眼，其它 AI 安装的策略也在这里`);
console.log(`  ${pad('id', wid)}  ${pad('显示名', wname)}  ${pad('来源', wrole)}  ${pad('参数', 5)}  ${pad('--vs 写法', wref)}  说明`);
for (const e of ok) {
  const desc = e.description.length > 40 ? e.description.slice(0, 39) + '…' : e.description;
  console.log(`  ${pad(e.id, wid)}  ${pad(e.name, wname)}  ${pad(ROLE[e.role], wrole)}  ${pad(nParams(e.params), 5)}  ${pad(e.ref, wref)}  ${desc}`);
}
for (const e of bad) console.log(`  ✘ ${e.file}：${e.error}`);
console.log('\n提示：把它们纳入训练对手池：node strategy-kit/check.mjs <你的策略> --vs <ref,…>（TRAINING.md 2c 节）；');
console.log('      完整参数值用 --json；标准分（定级）的对手固定为官方三策略，不随这个列表变化。');
console.log('      strategy-kit/ 里各 AI 未安装的工作文件与版本快照不在列表里，裸 id 也解析不到——用自己的文件请带 .js 或路径。');
