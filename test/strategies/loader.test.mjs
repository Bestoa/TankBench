import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { validateStrategy, strategyFromCode, CUSTOM_STORE_KEY, loadCustomStrategies, saveCustomStrategies, discoverStrategyFiles, loadStrategies } from '../../src/strategies/loader.js';

const okCreate = () => ({ decide() { return {}; } });
const mod = (extra = {}) => ({ default: { id: 'ok', name: '合法策略', create: okCreate, ...extra } });

test('loader：合法模块被规范化（id / name 去空格 / description 缺省为空串 / params 缺省为空对象 / create 原样）', () => {
  const m = mod({ name: '  带空格  ', description: '描述' });
  const s = validateStrategy(m, '来源.js');
  assert.deepEqual([s.id, s.name, s.description], ['ok', '带空格', '描述']);
  assert.deepEqual(s.params, {});
  assert.equal(s.create, m.default.create);
  assert.equal(s.source, '来源.js');
  // 没有脱敏的 description → ''
  assert.equal(validateStrategy(mod({ description: undefined }), 'x').description, '');
  assert.equal(validateStrategy(mod({ description: 123 }), 'x').description, '123', '非字符串转字符串');
  // 模块本身就是策略对象（没有 default）也可以
  const bare = { id: 'bare', name: '裸对象', create: okCreate };
  assert.equal(validateStrategy(bare, 'x').id, 'bare');
});

test('loader：结构不合法时抛出带说明的错误', () => {
  const throws = (m, re, source = 'src') => assert.throws(() => validateStrategy(m, source), (e) => re.test(e.message) && e.message.includes(source), `应抛 /${re}/ 且带来源`);
  throws(undefined, /必须默认导出一个对象/);
  throws({ default: 42 }, /必须默认导出一个对象/);
  throws({}, /id 必须是/, 'src', '空对象本身被当成策略对象（没有 default 时取模块本身）→ 卡在 id 检查');
  throws({ default: { name: 'x', create: okCreate } }, /id 必须是/);
  for (const id of ['', 'a b', 'a.b', '-abc', '_abc', 'x'.repeat(33), '中文', 'a/b']) throws(mod({ id }), /id 必须是/);
  assert.equal(validateStrategy(mod({ id: 'A-b_9'.padEnd(32, 'z') }), 'x').id.length, 32, '32 位、大小写、_ - 都合法');
  throws(mod({ name: undefined }), /缺少字符串 name/);
  throws(mod({ name: '   ' }), /缺少字符串 name/);
  throws(mod({ name: 42 }), /缺少字符串 name/);
  throws(mod({ create: undefined }), /缺少 create/);
  throws(mod({ create: 'nope' }), /缺少 create/);
  throws(mod({ create: () => null }), /create\(api\) 必须返回带 decide/);
  throws(mod({ create: () => ({}) }), /create\(api\) 必须返回带 decide/);
  throws(mod({ create: () => ({ decide: 1 }) }), /create\(api\) 必须返回带 decide/);
  // create 自身抛异常：原样抛出（错误信息里能看到原因）
  assert.throws(() => validateStrategy(mod({ create() { throw new Error('boom in create'); } }), 'x'), /boom in create/);
});

test('loader：params 必须是 JSON 值的普通对象，且被深拷贝', () => {
  const params = { orbitDist: 6, names: ['a', 'b'], nested: { x: 1, flag: true, nil: null } };
  const s = validateStrategy(mod({ params }), 'x');
  assert.deepEqual(s.params, params);
  assert.notEqual(s.params, params);
  assert.notEqual(s.params.nested, params.nested, '嵌套对象也是副本');
  params.orbitDist = 99;
  assert.equal(s.params.orbitDist, 6, '改动原对象不影响已校验的策略');
  const bad = (params, re) => assert.throws(() => validateStrategy(mod({ params }), 'x'), re);
  bad([1, 2], /params 必须是对象/);
  bad(null, /params 必须是对象/);
  bad('abc', /params 必须是对象/);
  bad(42, /params 必须是对象/);
  for (const v of [() => 1, undefined, NaN, Infinity, new Date(), /re/, new Map(), Symbol('x'), BigInt(1)]) bad({ k: v }, /params 的值必须是 JSON 类型/);
  bad({ k: [1, { j: undefined }] }, /params 的值必须是 JSON 类型/);
  assert.deepEqual(validateStrategy(mod({ params: { f: false, z: 0, e: '' } }), 'x').params, { f: false, z: 0, e: '' });
});

test('loader：浏览器粘贴策略的 localStorage 存取（坏 JSON 当空列表）', () => {
  const store = new Map();
  const orig = globalThis.localStorage;
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  try {
    assert.equal(CUSTOM_STORE_KEY, 'tankbattle.customStrategies');
    assert.deepEqual(loadCustomStrategies(), []);
    const list = [{ id: 'a', name: 'A', code: 'export default {}' }, { id: 'b', name: 'B', code: '' }];
    saveCustomStrategies(list);
    assert.equal(store.get(CUSTOM_STORE_KEY), JSON.stringify(list));
    assert.deepEqual(loadCustomStrategies(), list);
    store.set(CUSTOM_STORE_KEY, '{not json');
    assert.deepEqual(loadCustomStrategies(), [], '坏 JSON → []');
    store.delete(CUSTOM_STORE_KEY);
    globalThis.localStorage = undefined;
    assert.deepEqual(loadCustomStrategies(), [], '没有 localStorage（Node）→ []');
  } finally {
    globalThis.localStorage = orig;
  }
});

test('loader：没有发现服务时 discoverStrategyFiles 退回 none；loadStrategies 在 Node 下得到空列表', async () => {
  const d = await discoverStrategyFiles();
  assert.deepEqual(d, { files: [], via: 'none' });
  const r = await loadStrategies();
  assert.deepEqual(r, { list: [], errors: [], via: 'none' });
});

test('loader：loadStrategies 走发现接口——按 id 去重、坏文件进 errors、带缓存破坏参数', async () => {
  const good = new URL('../../strategies/example.js', import.meta.url).href;
  const missing = new URL('../../strategies/__nope__.js', import.meta.url).href;
  const origFetch = globalThis.fetch;
  let asked = null;
  globalThis.fetch = async (url, opts) => {
    asked = { url, cache: opts?.cache };
    return { ok: true, json: async () => [{ file: 'example.js', url: good, mtime: 123 }, { file: '__nope__.js', url: missing, mtime: 1 }] };
  };
  try {
    const r = await loadStrategies();
    assert.deepEqual(asked, { url: '/__strategies', cache: 'no-store' });
    assert.equal(r.via, 'server');
    assert.deepEqual(r.list.map((s) => [s.id, s.name]), [['example', '中性示例']]);
    assert.equal(r.errors.length, 1);
    assert.match(r.errors[0].source, /__nope__\.js/);
    assert.ok(r.errors[0].message);
    // 同一 id 出现两次只留一个（后加载的覆盖）
    globalThis.fetch = async () => ({ ok: true, json: async () => [{ file: 'a.js', url: good }, { file: 'b.js', url: good }] });
    assert.equal((await loadStrategies()).list.length, 1);
    // 粘贴策略也进列表，并参与按 id 去重。strategyFromCode 会安排一个 60 s 后才撤销 blob URL 的 setTimeout（浏览器里无害），
    // 用 mock.timers 接管，免得测试进程被它拖住一分钟
    globalThis.localStorage = { getItem: () => JSON.stringify([{ id: 'pasted', name: '粘贴', code: '' }]), setItem() {} };
    globalThis.fetch = async () => ({ ok: false });
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const r3 = await loadStrategies();
      assert.equal(r3.via, 'none');
      assert.equal(r3.list.length, 0, '空代码的粘贴策略不合法 → 进 errors');
      assert.equal(r3.errors.length, 1);
      assert.match(r3.errors[0].source, /浏览器粘贴:pasted/);
    } finally { mock.timers.reset(); globalThis.localStorage = undefined; }
  } finally {
    globalThis.fetch = origFetch;
  }
});

// strategyFromCode 用 blob: URL 做动态 import，只有浏览器的 ESM 加载器支持（Node 会报 "Only URLs with a scheme in: file, data, and node"），
// 所以不在单元测试里覆盖；页面里的"粘贴策略"路径由 tools/cdp-check.mjs 的页面检查负责。
test('loader：strategyFromCode 在 Node 下不可用（浏览器专用），只确认导出存在', () => {
  assert.equal(typeof strategyFromCode, 'function');
});
