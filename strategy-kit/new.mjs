#!/usr/bin/env node
// 新建策略文件：node strategy-kit/new.mjs <id> [显示名]
//   从 template.js 复制为 strategy-kit/<id>.js，并把 id / name 替换掉。
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT = dirname(fileURLToPath(import.meta.url));
const [id, name] = process.argv.slice(2);
if (!id || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(id)) {
  console.log('用法: node strategy-kit/new.mjs <id> [显示名]   （id：1~32 位字母、数字、_ 或 -）');
  process.exit(2);
}
const dest = resolve(KIT, `${id}.js`);
if (existsSync(dest)) { console.log(`已存在：${dest}`); process.exit(1); }
let code = readFileSync(resolve(KIT, 'template.js'), 'utf8');
code = code.replace("id: 'mybot',", `id: '${id}',`).replace("name: '我的机器人',", `name: '${(name || id).replace(/'/g, "\\'")}',`);
writeFileSync(dest, code);
console.log(`已创建 ${dest}`);
console.log(`下一步：编辑它，然后运行  node strategy-kit/check.mjs ${id}.js`);
