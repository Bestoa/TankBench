import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = join(ROOT, 'strategy-kit', 'list.mjs');
const run = (args, cwd = ROOT) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', cwd });
const parse = (r) => { assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout); };
const OK = `export default { id: 'zz-list-ok', name: '列表测试', description: 'd', params: { a: 1 }, create() { return { decide() { return {}; } }; } };\n`;
const BAD = `export default { id: 'has space', name: 'x', create() { return { decide() { return {}; } }; } };\n`;

test('list --json：包含官方三策略（role=official、installed）、参考策略 kit-verify、模板；字段齐全且文件存在；不列出 kit 里的工作文件', () => {
  const list = parse(run(['--json']));
  const by = Object.fromEntries(list.filter((e) => !e.error).map((e) => [`${e.role}:${e.file}`, e]));
  for (const id of ['example', 'demo-attack', 'demo-defense']) {
    const e = by[`official:strategies/${id}.js`];
    assert.ok(e, `应有官方策略 ${id}`);
    assert.deepEqual([e.id, e.role, e.installed, e.ref], [id, 'official', true, id]);
  }
  const kv = by['sample:strategy-kit/samples/kit-verify.js'];
  assert.ok(kv, '参考策略 kit-verify');
  assert.deepEqual([kv.id, kv.installed, kv.ref], ['kit-verify', false, 'kit-verify'], '参考策略可以用 id 当 --vs');
  const tpl = by['template:strategy-kit/template.js'];
  assert.ok(tpl, '模板');
  assert.deepEqual([tpl.id, tpl.ref], ['mybot', 'strategy-kit/template.js'], 'kit 内文件用相对路径当 --vs');
  for (const e of list) {
    if (e.error) { assert.equal(typeof e.file, 'string'); continue; }
    assert.equal(typeof e.id, 'string'); assert.equal(typeof e.name, 'string'); assert.equal(typeof e.description, 'string');
    assert.equal(typeof e.params, 'object'); assert.ok(e.params !== null);
    assert.ok(['official', 'user', 'sample', 'template', 'extra'].includes(e.role), `不应出现私有角色：${e.role}`);
    assert.equal(typeof e.installed, 'boolean');
    assert.ok(existsSync(resolve(ROOT, e.file)), `文件应存在：${e.file}`);
    assert.ok(e.ref === e.id || e.ref === e.file, `--vs 写法 = id 或相对路径：${e.ref}`);
  }
  // 官方在前
  const roles = list.filter((e) => !e.error).map((e) => e.role);
  assert.deepEqual(roles.slice(0, 3), ['official', 'official', 'official']);
  // 公平：strategy-kit/ 里各 AI 未安装的工作文件、versions/ 快照、third-party/ 都不列出
  assert.ok(!list.some((e) => /^strategy-kit\/(?!samples\/|template\.js)/.test(e.file ?? '')), `kit 私有文件不应出现：${JSON.stringify(list.filter((e) => /^strategy-kit\/(?!samples\/|template\.js)/.test(e.file ?? '')))}`);
  assert.ok(!list.some((e) => /^third-party\//.test(e.file ?? '')), 'third-party/ 不出现');
});

test('list：strategy-kit/ 里新建的工作文件立刻不可见（其它 AI 看不到你未完成的工作）', () => {
  const { writeFileSync, rmSync } = require_fs();
  const id = `zz-private-${process.pid}`;
  const file = join(ROOT, 'strategy-kit', `${id}.js`);
  writeFileSync(file, OK.replace('zz-list-ok', id));
  try {
    const list = parse(run(['--json']));
    assert.ok(!list.some((e) => e.id === id), '私有工作文件不应被列出');
    assert.ok(!list.some((e) => e.file === `strategy-kit/${id}.js`));
  } finally { rmSync(file, { force: true }); }
});
function require_fs() { return { writeFileSync, rmSync }; }

test('list 人类模式：表头、三个官方显示名、提示', () => {
  const r = run([]);
  assert.equal(r.status, 0, r.stderr);
  for (const s of ['可用策略', '中性示例', '进攻演示·突袭者', '防守演示·守望者', '--vs 写法', 'TRAINING.md 2c']) assert.ok(r.stdout.includes(s), `输出应包含 ${s}`);
});

test('list 额外目录：合法文件按 extra 列出，非法文件带 error', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tb-list-'));
  try {
    writeFileSync(join(dir, 'ok.js'), OK);
    writeFileSync(join(dir, 'bad.js'), BAD);
    const list = parse(run(['--json', dir]));
    const ok = list.find((e) => e.file && e.file.endsWith('ok.js'));
    const bad = list.find((e) => e.file && e.file.endsWith('bad.js'));
    assert.deepEqual([ok.id, ok.role, ok.params.a, ok.installed], ['zz-list-ok', 'extra', 1, false]);
    assert.match(bad.error, /id 必须是/);
    const human = run([dir]);
    assert.equal(human.status, 0, '有加载失败的条目也不算失败');
    assert.ok(human.stdout.includes('✘') && human.stdout.includes('bad.js'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('list 在 strategy-kit/ 目录内执行也可以；不存在的额外路径以 error 条目报告', () => {
  const r = spawnSync(process.execPath, ['list.mjs', '--json'], { encoding: 'utf8', cwd: join(ROOT, 'strategy-kit') });
  assert.equal(r.status, 0, r.stderr);
  const list = JSON.parse(r.stdout);
  assert.ok(list.some((e) => e.role === 'official'));
  // --json 是开关，不会吞掉后面的 token；不存在的路径按"加载失败"列出而不是让整个命令失败
  const extra = parse(run(['--json', 'zz-does-not-exist.js']));
  const bad = extra.find((e) => e.error);
  assert.ok(bad && /zz-does-not-exist\.js$/.test(bad.file), JSON.stringify(bad));
  assert.match(bad.error, /找不到策略/);
});
