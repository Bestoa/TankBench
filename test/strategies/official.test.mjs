import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathToFileURL } from 'node:url';
import { validateStrategy } from '../../src/strategies/loader.js';
import { staticCheck, timed, lineupRegistry } from '../../strategy-kit/lib/eval.mjs';
import { Match } from '../../src/engine/match.js';
import { CONFIG } from '../../src/engine/config.js';
import { makeWorld, ofType, DT, quiet } from '../helpers.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const OFFICIAL = { 'example': '中性示例', 'demo-attack': '进攻演示·突袭者', 'demo-defense': '防守演示·守望者' };
const load = (file) => import(pathToFileURL(resolve(ROOT, file)).href).then((m) => validateStrategy(m, file));
const read = (file) => readFileSync(resolve(ROOT, file), 'utf8');

test('策略文件：官方三策略结构合法、id 与文件名一致、显示名正确、零 import 与禁用项', async () => {
  for (const [id, name] of Object.entries(OFFICIAL)) {
    const file = `strategies/${id}.js`;
    assert.ok(existsSync(resolve(ROOT, file)), `${file} 应存在`);
    const s = await load(file);
    assert.equal(s.id, id);
    assert.equal(s.name, name, `${id} 的显示名`);
    assert.ok(s.description.length > 10, '应有说明文字（下拉框 / 记分板用）');
    assert.deepEqual(s.params, {}, '官方策略当前不声明 params');
    assert.deepEqual(staticCheck(read(file)), [], `${id} 应通过 L0 静态检查`);
  }
  // strategies/ 里可能有用户 --install 进来的其它策略：它们也必须合法
  for (const f of readdirSync(resolve(ROOT, 'strategies')).filter((x) => x.endsWith('.js'))) {
    if (f in OFFICIAL || Object.keys(OFFICIAL).some((id) => `${id}.js` === f)) continue;
    const s = await load(`strategies/${f}`);
    assert.equal(s.id, basename(f, '.js'), `安装进来的策略文件名应等于 id：${f}`);
    assert.deepEqual(staticCheck(read(`strategies/${f}`)), [], `${f} 应通过 L0 静态检查`);
  }
});

test('策略文件：模板与参考策略合法；new.mjs 依赖的两处字面量还在', async () => {
  const t = await load('strategy-kit/template.js');
  assert.equal(t.id, 'mybot');
  assert.equal(t.name, '我的机器人');
  const code = read('strategy-kit/template.js');
  assert.ok(code.includes("id: 'mybot',"), "new.mjs 用字面量替换 id: 'mybot',");
  assert.ok(code.includes("name: '我的机器人',"), "new.mjs 用字面量替换 name: '我的机器人',");
  assert.deepEqual(staticCheck(code), []);
  const k = await load('strategy-kit/samples/kit-verify.js');
  assert.equal(k.id, 'kit-verify');
  assert.equal(k.name, '验证·AI新作');
  assert.deepEqual(staticCheck(read('strategy-kit/samples/kit-verify.js')), [], 'kit-verify 是"只读 kit 写出的策略"，本身必须过 L0');
});

test('策略文件：官方策略与参考策略各打 1 回合——无异常、无 NaN、能结束', async () => {
  const example = await load('strategies/example.js');
  for (const file of ['strategies/example.js', 'strategies/demo-attack.js', 'strategies/demo-defense.js', 'strategy-kit/samples/kit-verify.js', 'strategy-kit/template.js']) {
    const cand = timed(await load(file));
    const { registry, ids } = lineupRegistry([cand, example]);          // 候选可能就是 example 本身：按槽位登记，别让同 id 覆盖掉计时包装
    const events = [];
    const match = new Match(() => ({ teams: 2, strategyIds: ids, rounds: 1, seed: `smoke-${cand.id}` }), registry);
    match.onEvent = (ev) => events.push(ev);
    await quiet(() => {
      match.start();
      let steps = 0;
      const maxSteps = Math.round((CONFIG.round.timeLimit + CONFIG.round.countdown + 3.2 + 4) * 60) + 600;
      while (match.phase !== 'matchOver' && steps++ < maxSteps) match.step(DT);
    });
    assert.equal(match.phase, 'matchOver', `${file}：回合应在时限内结束`);
    assert.equal(ofType(events, 'error').length, 0, `${file}：不应有策略异常 / 参数警告`);
    assert.ok(cand.stat.calls > 100, `${file}：decide 应被调用（${cand.stat.calls} 次）`);
    assert.ok(cand.stat.maxMs < 250, `${file}：单次 decide 不应有秒级卡顿（${cand.stat.maxMs} ms；并行跑测试时 CPU 争用会放大耗时，所以阈值放宽）`);
    for (const t of match.world.tanks) assert.ok([t.x, t.y, t.heading, t.turret, t.hp].every(Number.isFinite), `${file}：坦克状态含非有限数`);
    assert.ok(ofType(events, 'roundEnd').length === 1);
  }
});

test('策略文件：api 的每个方法都写进了 strategy-api.d.ts（规范里的类型参考不漏项）', () => {
  const { world } = makeWorld();
  const dts = read('strategies/strategy-api.d.ts');
  for (const key of Object.keys(world.tanks[0].api)) {
    assert.ok(new RegExp(`\\b${key}\\b`).test(dts), `api.${key} 在 strategy-api.d.ts 里没有出现`);
  }
  for (const needle of ['zoneAvoid', 'inZone', 'params', 'timedOut', 'unreachable', 'angleTo(self', 'ramp', 'create(api', 'decide(obs']) assert.ok(dts.includes(needle), `strategy-api.d.ts 应包含 "${needle}"`);
  assert.ok(dts.includes("readonly config"), 'config 应标为只读');
});

test('策略文件：manifest.json 列出官方三策略（无发现服务时的静态清单）', () => {
  const manifest = JSON.parse(read('strategies/manifest.json'));
  const list = Array.isArray(manifest) ? manifest : manifest.files ?? manifest.strategies;
  const names = JSON.stringify(list);
  for (const id of Object.keys(OFFICIAL)) assert.ok(names.includes(`${id}.js`), `manifest.json 应包含 ${id}.js`);
});

test('策略文件：规范里嵌入的 Demo 代码块标记齐全（build-spec.mjs 同步用）', () => {
  const spec = read('strategy-kit/STRATEGY_SPEC.md');
  for (const f of ['strategies/strategy-api.d.ts', 'strategies/demo-attack.js', 'strategies/demo-defense.js', 'strategies/example.js']) {
    assert.ok(spec.includes(`// ── ${f} ──`), `规范应有 ${f} 的代码块`);
  }
  // 嵌入的示例代码与源码一致（防止改了源码忘记跑 build-spec）
  const block = (f) => { const m = spec.match(new RegExp('```(?:js|ts)\\n// ── ' + f.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') + ' ──\\n([\\s\\S]*?)\\n```')); return m && m[1]; };
  for (const f of ['strategies/example.js', 'strategies/demo-attack.js', 'strategies/demo-defense.js', 'strategies/strategy-api.d.ts']) {
    assert.equal((block(f) ?? '').trimEnd(), read(f).trimEnd(), `${f} 与规范里嵌入的版本不一致：运行 node tools/build-spec.mjs`);
  }
});
