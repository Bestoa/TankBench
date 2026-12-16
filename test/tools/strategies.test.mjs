// tools/lib/strategies.mjs：按 id / 文件名 / 路径加载策略，quiet 控制打印，找不到时的错误提示
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OFFICIAL, STRATEGY_DIR, loadStrategySpec } from '../../tools/lib/strategies.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
process.chdir(ROOT);                                             // loadStrategySpec 的第一个候选路径相对于 cwd

/** 临时接住 console.log（loadStrategySpec 用它打印"已加载"），返回捕获到的行 */
async function captureLog(fn) {
  const orig = console.log, lines = [];
  console.log = (...a) => lines.push(a.map(String).join(' '));
  try { await fn(); } finally { console.log = orig; }
  return lines;
}

test('strategies：OFFICIAL 固定为三个官方策略', () => {
  assert.deepEqual(OFFICIAL, ['demo-attack', 'demo-defense', 'example']);
});

test('strategies：STRATEGY_DIR 指向仓库根目录下的 strategies/', () => {
  assert.equal(STRATEGY_DIR, resolve(ROOT, 'strategies'));
});

test('strategies：id / 文件名 / 绝对路径 三种写法加载的是同一个策略', async () => {
  const byId = await loadStrategySpec('example', { quiet: true });
  const byFile = await loadStrategySpec('example.js', { quiet: true });
  const byPath = await loadStrategySpec(join(STRATEGY_DIR, 'example.js'), { quiet: true });
  for (const s of [byId, byFile, byPath]) {
    assert.equal(s.id, 'example');
    assert.equal(typeof s.name, 'string');
    assert.ok(s.name.length > 0);
    assert.equal(typeof s.create, 'function');
    assert.equal(s.source, join(STRATEGY_DIR, 'example.js'), 'source 应是解析到的绝对路径');
  }
  // 同一个文件只 import 一次：三份 spec 的 create 是同一个函数；spec 对象本身各自独立（每次都重新校验）
  assert.equal(byId.create, byFile.create);
  assert.equal(byFile.create, byPath.create);
  assert.notEqual(byId, byFile);
});

test('strategies：quiet=false 打印"已加载 … id=… name=…"，quiet=true 不打印', async () => {
  const loud = await captureLog(() => loadStrategySpec('example'));
  assert.equal(loud.length, 1);
  assert.match(loud[0], /^已加载 .*strategies\/example\.js: id="example" name=".+"/);
  const silent = await captureLog(() => loadStrategySpec('example', { quiet: true }));
  assert.deepEqual(silent, []);
});

test('strategies：找不到时抛出带提示的错误（消息含"找不到策略"与官方 id 列表）', async () => {
  await assert.rejects(
    loadStrategySpec('nope-xyz', { quiet: true }),
    (e) => e instanceof Error && /找不到策略 "nope-xyz"/.test(e.message) && /demo-attack \/ demo-defense \/ example/.test(e.message),
  );
});

test('strategies：临时目录里的策略文件按路径加载，params 原样返回', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tb-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'tb-tmp-strategy.js');
  writeFileSync(file, `export default { id: 'tb-tmp', name: '临时策略', description: '测试用', params: { a: 1, b: 'x' },\n  create() { return { decide() { return { throttle: 0, turn: 0, aim: 0, fire: false }; } }; } };\n`);
  const s = await loadStrategySpec(file, { quiet: true });
  assert.equal(s.id, 'tb-tmp');
  assert.equal(s.name, '临时策略');
  assert.equal(s.description, '测试用');
  assert.deepEqual(s.params, { a: 1, b: 'x' });
  assert.equal(s.source, file);
  assert.equal(typeof s.create, 'function');
});
