// tools/build-spec.mjs：把规范里嵌入的 4 个代码块与源码同步；重复运行必须幂等
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, rmSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SPEC = join(ROOT, 'strategy-kit', 'STRATEGY_SPEC.md');
const FILES = ['strategies/strategy-api.d.ts', 'strategies/demo-attack.js', 'strategies/demo-defense.js', 'strategies/example.js'];

test('build-spec：对当前仓库运行后 STRATEGY_SPEC.md 内容不变（已同步 → 幂等），stdout 报告 4/4', () => {
  const before = readFileSync(SPEC);
  try {
    const r = spawnSync(process.execPath, ['tools/build-spec.mjs'], { encoding: 'utf8', cwd: ROOT });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /已同步 4\/4 个代码块到 strategy-kit\/STRATEGY_SPEC\.md/);
    assert.equal(r.stderr.includes('文档中未找到'), false, '四个代码块都应能在规范里找到');
    const after = readFileSync(SPEC);
    assert.ok(after.equals(before), '规范已与源码同步时，运行 build-spec 不应改变任何字节');
  } finally {
    if (!readFileSync(SPEC).equals(before)) writeFileSync(SPEC, before);   // 失败时恢复，不在仓库里留下改动
  }
});

test('build-spec：源码变化后能把规范里对应的代码块更新（在临时副本上验证）', (t) => {
  // 复制脚本 + 规范 + 4 个源文件到临时目录（保持相对布局），不碰仓库里的真实文件
  const dir = mkdtempSync(join(tmpdir(), 'tb-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'tools'));
  mkdirSync(join(dir, 'strategy-kit'));
  mkdirSync(join(dir, 'strategies'));
  copyFileSync(join(ROOT, 'tools', 'build-spec.mjs'), join(dir, 'tools', 'build-spec.mjs'));
  copyFileSync(SPEC, join(dir, 'strategy-kit', 'STRATEGY_SPEC.md'));
  for (const f of FILES) copyFileSync(join(ROOT, f), join(dir, f));
  // 改动副本里的 example.js：末尾加一行标记
  appendFileSync(join(dir, 'strategies', 'example.js'), '\n// tb-test-marker\n');
  const r = spawnSync(process.execPath, ['tools/build-spec.mjs'], { encoding: 'utf8', cwd: dir });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /已同步 4\/4/);
  const md = readFileSync(join(dir, 'strategy-kit', 'STRATEGY_SPEC.md'), 'utf8');
  assert.ok(md.includes('// tb-test-marker'), '规范里 example.js 的代码块应被更新为带标记的新内容');
  assert.equal(readFileSync(SPEC).equals(readFileSync(join(dir, 'strategy-kit', 'STRATEGY_SPEC.md'))), false);
  // 再跑一次：已同步后不再变化
  const r2 = spawnSync(process.execPath, ['tools/build-spec.mjs'], { encoding: 'utf8', cwd: dir });
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal(readFileSync(join(dir, 'strategy-kit', 'STRATEGY_SPEC.md'), 'utf8'), md);
  // 代码块格式：```js / // ── 路径 ── / 代码 / ```
  const block = md.match(/```js\n\/\/ ── strategies\/example\.js ──\n[\s\S]*?\n```/);
  assert.ok(block, '应有 example.js 的代码块');
  assert.ok(block[0].endsWith('// tb-test-marker\n```'));
  assert.equal((md.match(/```ts\n\/\/ ── strategies\/strategy-api\.d\.ts ──\n/g) || []).length, 1, '.d.ts 用 ts 代码块');
});
