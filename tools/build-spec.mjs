// 同步 strategy-kit/STRATEGY_SPEC.md 里嵌入的代码块与源码（可重复运行）。
// 规则：文档中的 <<<FILE:path>>> 占位符，或已有的 "```lang / // ── path ── / ... / ```" 代码块，
//       都会被替换为对应文件的当前内容。
// 用法：node tools/build-spec.mjs
import { readFileSync, writeFileSync } from 'node:fs';

const FILES = [
  'strategies/strategy-api.d.ts',
  'strategies/demo-attack.js',
  'strategies/demo-defense.js',
  'strategies/example.js',
];
const SPEC = new URL('../strategy-kit/STRATEGY_SPEC.md', import.meta.url);
let md = readFileSync(SPEC, 'utf8');
let n = 0;
for (const path of FILES) {
  const code = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').trimEnd();
  const lang = path.endsWith('.d.ts') ? 'ts' : 'js';
  const block = `\`\`\`${lang}\n// ── ${path} ──\n${code}\n\`\`\``;
  const esc = path.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const marker = new RegExp(`<<<FILE:${esc}>>>`);
  const existing = new RegExp('```(?:js|ts)\\n// ── ' + esc + ' ──\\n[\\s\\S]*?\\n```');
  if (marker.test(md)) { md = md.replace(marker, block); n++; }
  else if (existing.test(md)) { md = md.replace(existing, block); n++; }
  else console.warn(`文档中未找到 ${path} 的占位符或代码块`);
}
writeFileSync(SPEC, md);
console.log(`已同步 ${n}/${FILES.length} 个代码块到 strategy-kit/STRATEGY_SPEC.md`);
