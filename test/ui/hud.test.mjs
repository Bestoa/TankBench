// src/ui/hud.js：用一个 ~75 行的极简 DOM（支持 innerHTML 解析、简单选择器、classList、style、事件）测 HUD 的纯逻辑：
// 分段控件与按钮绑定、fps/暂停/提示条、策略列表与下拉框、事件 → 战报/横幅文案、记分板与标签的每帧更新。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HUD } from '../../src/ui/hud.js';
import { CONFIG } from '../../src/engine/config.js';
import { makeWorld, startBattle, tank } from '../helpers.mjs';

// ---- 极简 DOM：只实现 hud.js 用到的部分 ----
class ClassList {
  constructor(el) { this.el = el; }
  _set(v, on) { const s = new Set(this.el.className.split(/\s+/).filter(Boolean)); on ? s.add(v) : s.delete(v); this.el.className = [...s].join(' '); }
  add(...vs) { vs.forEach((v) => this._set(v, true)); } remove(...vs) { vs.forEach((v) => this._set(v, false)); }
  toggle(v, on) { this._set(v, on === undefined ? !this.contains(v) : on); } contains(v) { return this.el.className.split(/\s+/).includes(v); }
}
/** 选择器：tag / .class / [attr="v"] 的组合，空格表示祖先链（如 ".bar i"） */
function matches(el, sel) {
  const parts = sel.trim().split(/\s+/);
  let node = el;
  for (let i = parts.length - 1; i >= 0; i--) {
    const m = parts[i].match(/^([a-z]+)?((?:\.[\w-]+|\[[^\]]+\])*)$/i);
    if (!m) return false;
    const conds = [...m[2].matchAll(/\.([\w-]+)|\[([\w-]+)="([^"]*)"\]/g)].map(([, cls, attr, val]) => (cls ? (n) => n.classList.contains(cls) : (n) => n.getAttribute(attr) === val));
    while (node && node.tagName !== '#TEXT' && node.tagName !== '#ROOT') {
      if ((!m[1] || node.tagName === m[1].toUpperCase()) && conds.every((f) => f(node))) break;
      node = node.parentNode;
    }
    if (!node || node.tagName === '#TEXT' || node.tagName === '#ROOT') return false;
    node = node.parentNode;
  }
  return true;
}
class El {
  constructor(tag, doc) {
    this.tagName = tag.toUpperCase(); this.ownerDocument = doc; this.children = []; this.parentNode = null; this.className = ''; this._text = ''; this._html = ''; this.value = '';
    this.listeners = {}; this.offsetWidth = 0;
    this.dataset = new Proxy({}, { set: (t, k, v) => { t[k] = String(v); return true; } });   // 真实 DOMStringMap 存字符串
    this.style = { display: '', transform: '', width: '', setProperty: (k, v) => { this.style[k] = v; }, getPropertyValue: (k) => this.style[k] };
    this.classList = new ClassList(this);
  }
  get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join('') : this._text; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get innerHTML() { return this._html; }
  set innerHTML(html) { this._html = String(html); this._text = ''; this.children = parse(String(html), this.ownerDocument); this.children.forEach((c) => { c.parentNode = this; }); }
  append(...ns) { for (const n of ns) { n.parentNode = this; this.children.push(n); } }
  appendChild(n) { this.append(n); return n; }
  prepend(n) { n.parentNode = this; this.children.unshift(n); }
  get lastChild() { return this.children[this.children.length - 1] ?? null; }
  remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((c) => c !== this); this.parentNode = null; }
  setAttribute(k, v) { if (k === 'class') this.className = v; else if (k.startsWith('data-')) this.dataset[k.slice(5)] = v; else this[k] = v; }
  getAttribute(k) { return k.startsWith('data-') ? this.dataset[k.slice(5)] : k === 'class' ? this.className : this[k]; }
  addEventListener(t, fn) { (this.listeners[t] ??= []).push(fn); }
  dispatch(t, ev = {}) { for (const fn of this.listeners[t] ?? []) fn({ target: this, ...ev }); }
  querySelectorAll(sel) { const out = []; const walk = (n) => { for (const c of n.children) { if (!c.tagName.startsWith('#') && matches(c, sel)) out.push(c); walk(c); } }; walk(this); return out; }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  focus() { this.focused = true; }
}
/** 只认 <tag attr="v">…</tag> 与文本；hud.js 拼的 HTML 都是良构的 */
function parse(html, doc) {
  const root = new El('#root', doc); let cur = root;
  for (const m of html.matchAll(/<\/([a-z0-9]+)\s*>|<([a-z0-9]+)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/gi)) {
    if (m[1]) { if (cur !== root) cur = cur.parentNode; }
    else if (m[2]) { const el = new El(m[2], doc); for (const a of (m[3] || '').matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) el.setAttribute(a[1], a[2] ?? ''); cur.appendChild(el); cur = el; }
    else if (m[4].trim()) { const t = new El('#text', doc); t._text = m[4]; cur.appendChild(t); }
  }
  return root.children;
}
function makeDoc() {
  const ids = new Map();
  const doc = { createElement: (tag) => new El(tag, doc), getElementById(id) { if (!ids.has(id)) { const el = new El('div', doc); el.id = id; ids.set(id, el); } return ids.get(id); } };
  return doc;
}
function makeHandlers(over = {}) {
  const calls = [];
  const h = { calls };
  for (const name of ['onStart', 'onPause', 'onNewMap', 'onRetryWebGPU', 'onSpeed', 'onRounds', 'onTeams', 'onSeed', 'onOverlay', 'onStrategy', 'onRemoveStrategy']) h[name] = (...a) => { calls.push([name, ...a]); };
  h.onAddStrategy = async (code) => { calls.push(['onAddStrategy', code]); return over.addResult ?? { ok: true, name: '粘贴机器人' }; };
  h.onListStrategies = () => over.list ?? [];
  h.onStrategyErrors = () => over.errors ?? [];
  return h;
}
/** 假定时器：showBanner / openStrategyDialog 用到 setTimeout；测试里手动触发，不让进程真的等 */
function withTimers(fn) {
  const st = globalThis.setTimeout, ct = globalThis.clearTimeout, timers = [];
  globalThis.setTimeout = (cb, ms) => { const id = timers.length + 1; timers.push({ id, cb, ms, cleared: false }); return id; };
  globalThis.clearTimeout = (id) => { const t = timers.find((x) => x.id === id); if (t) t.cleared = true; };
  try { return fn(timers, (t) => { if (!t.cleared) t.cb(); }); } finally { globalThis.setTimeout = st; globalThis.clearTimeout = ct; }
}
const css = (c, a = 1) => `rgba(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)},${a})`;
const RED = css(CONFIG.colors[0]), BLUE = css(CONFIG.colors[1]);
const $ = (hud, id) => hud.$(id);
const texts = (el) => el.children.map((c) => c.textContent);
const setup = (over) => { const hud = new HUD(makeDoc(), { strategies: [], handlers: makeHandlers(over) }); return { hud, h: hud.h, calls: hud.h.calls }; };
/** 开打后的 2 方世界 + 一个最小 match 对象 */
function liveMatch() {
  const { world } = makeWorld({ teams: 2 });
  startBattle(world);
  const match = { world, scores: [1, 0], phase: 'running', round: 1, settings: { rounds: 3 } };
  return { world, match };
}

// ---------------------------------------------------------------- 构造 / 控件
test('构造：三组分段控件按给定档位生成按钮，默认档带 on；点按钮切换并回调', () => {
  const { hud, calls } = setup();
  const seg = (id) => $(hud, id).children;
  assert.deepEqual(texts($(hud, 'speed-seg')), ['0.5×', '1×', '2×', '4×', '8×']);
  assert.deepEqual(texts($(hud, 'rounds-seg')), ['1 回合', '3 回合', '5 回合', '7 回合', '9 回合']);
  assert.deepEqual(texts($(hud, 'teams-seg')), ['1v1', '3 方', '4 方', '5 方', '6 方', '7 方', '8 方']);
  assert.deepEqual(seg('speed-seg').map((b) => b.className), ['', 'on', '', '', '']);
  assert.deepEqual(seg('rounds-seg').map((b) => b.className), ['', '', 'on', '', '']);
  assert.deepEqual(seg('teams-seg').map((b) => b.className), ['', '', 'on', '', '', '', ''], '默认 4 方');
  assert.deepEqual(seg('speed-seg').map((b) => b.dataset.v), ['0.5', '1', '2', '4', '8']);
  seg('speed-seg')[4].onclick();
  assert.deepEqual(calls, [['onSpeed', 8]]);
  assert.deepEqual(seg('speed-seg').map((b) => b.className), ['', '', '', '', 'on']);
  hud.setSpeed(0.5); hud.setRounds(9); hud.setTeams(2);
  assert.deepEqual([seg('speed-seg')[0].className, seg('rounds-seg')[4].className, seg('teams-seg')[0].className], ['on', 'on', 'on']);
});

test('构造：按钮与输入框都接到 handlers', () => {
  const { hud, calls } = setup();
  $(hud, 'btn-start').onclick(); $(hud, 'btn-pause').onclick(); $(hud, 'btn-map').onclick(); $(hud, 'banner-btn').onclick(); $(hud, 'gpu-retry').onclick();
  assert.deepEqual(calls, [['onStart'], ['onPause'], ['onNewMap'], ['onStart'], ['onRetryWebGPU']]);
  $(hud, 'seed').dispatch('input', { target: { value: '  map-7  ' } });
  assert.deepEqual(calls[5], ['onSeed', 'map-7'], 'seed 去掉首尾空白');
  $(hud, 'ck-intent').dispatch('change', { target: { checked: true } });
  $(hud, 'ck-labels').dispatch('change', { target: { checked: false } });
  $(hud, 'ck-particles').dispatch('change', { target: { checked: true } });
  $(hud, 'ck-zone').dispatch('change', { target: { checked: false } });
  assert.deepEqual(calls.slice(6), [['onOverlay', 'intent', true], ['onOverlay', 'labels', false], ['onOverlay', 'particles', true], ['onOverlay', 'zone', false]]);
});

test('fps / 暂停 / GPU 信息 / 提示条 / 致命错误', () => {
  const { hud } = setup();
  let writes = 0; const fpsEl = $(hud, 'fps');
  Object.defineProperty(fpsEl, 'textContent', { get: () => fpsEl._t, set: (v) => { writes++; fpsEl._t = v; } });
  hud.setFps(60); hud.setFps(60); hud.setFps(59);
  assert.equal(writes, 2, '值没变就不写 DOM');
  assert.equal(fpsEl.textContent, '59 fps');
  hud.setPaused(true);
  assert.deepEqual([$(hud, 'btn-pause').textContent, $(hud, 'btn-pause').classList.contains('on')], ['▶ 继续', true]);
  hud.setPaused(false);
  assert.deepEqual([$(hud, 'btn-pause').textContent, $(hud, 'btn-pause').classList.contains('on')], ['⏸ 暂停', false]);
  hud.setGpuInfo('WebGPU · 假显卡', true);
  assert.deepEqual([$(hud, 'gpu-info').textContent, $(hud, 'gpu-info').classList.contains('warn')], ['WebGPU · 假显卡', true]);
  hud.setGpuInfo('Canvas2D');
  assert.equal($(hud, 'gpu-info').classList.contains('warn'), false);
  hud.setGpuNotice('GPU 不可用');
  assert.deepEqual([$(hud, 'gpu-notice').classList.contains('hidden'), $(hud, 'gpu-notice-text').textContent], [false, 'GPU 不可用']);
  hud.setNotice('strategies', null);
  assert.equal($(hud, 'gpu-notice').classList.contains('hidden'), false, '清除别的类别不影响当前提示');
  hud.setNotice('strategies', '没有策略');
  assert.equal($(hud, 'gpu-notice-text').textContent, '没有策略', '同类位置被新消息替换');
  hud.setGpuNotice(null);
  assert.equal($(hud, 'gpu-notice').classList.contains('hidden'), false, '只清除同类 → strategies 的提示仍在');
  hud.setNotice('strategies', null);
  assert.equal($(hud, 'gpu-notice').classList.contains('hidden'), true);
  hud.fatal('<b>WebGPU 初始化失败</b>');
  assert.deepEqual([$(hud, 'fallback').innerHTML, $(hud, 'fallback').classList.contains('hidden'), $(hud, 'hud').classList.contains('hidden')], ['<b>WebGPU 初始化失败</b>', false, true]);
});

// ---------------------------------------------------------------- 策略列表
test('setStrategies：默认轮流分配且非示例优先；保留仍存在的选择；每队一个下拉框', () => {
  const { hud, calls } = setup();
  const list = [{ id: 'example', name: '中性示例', description: '规范最小实现' }, { id: 'a', name: 'A', source: 'strategies/a.js' }, { id: 'b', name: 'B' }];
  hud.setStrategies(list);
  assert.deepEqual(hud.strategyIds, ['a', 'b', 'example', 'a', 'b', 'example', 'a', 'b']);
  assert.deepEqual(hud.getStrategyIds(4), ['a', 'b', 'example', 'a']);
  const rows = $(hud, 'team-list').children;
  assert.equal(rows.length, 4, '默认 4 队');
  assert.deepEqual(rows.map((r) => r.children[1].textContent), ['红队', '蓝队', '绿队', '黄队']);
  assert.deepEqual(rows.map((r) => r.children[0].style.getPropertyValue('--c')), CONFIG.colors.slice(0, 4).map((c) => css(c)));
  const sel = rows[1].children[2];
  assert.equal(sel.tagName, 'SELECT');
  assert.deepEqual(sel.children.map((o) => [o.value, o.textContent]), [['example', '中性示例'], ['a', 'A'], ['b', 'B']]);
  assert.equal(sel.children[0].title, 'example — 规范最小实现', 'title = id — 描述');
  assert.equal(sel.children[1].title, 'a（strategies/a.js）');
  assert.equal(sel.value, 'b');
  sel.value = 'a'; sel.onchange();
  assert.deepEqual(calls, [['onStrategy', 1, 'a']]);
  assert.equal(hud.strategyIds[1], 'a');
  hud.setStrategies(list, ['b', 'b', 'b', 'b']);
  assert.deepEqual(hud.strategyIds.slice(0, 4), ['b', 'b', 'b', 'b'], '指定的偏好优先');
  hud.setStrategies([{ id: 'c', name: 'C' }]);
  assert.deepEqual(hud.strategyIds, new Array(8).fill('c'), '旧选择不存在时回退到列表');
  assert.equal($(hud, 'team-list').children[0].children[2].value, 'c');
  hud.setStrategy(0, 'zz');
  assert.equal(hud.strategyIds[0], 'zz');
  assert.deepEqual(hud.getStrategyIds(2), ['zz', 'c']);
  hud.setStrategies([]);
  assert.deepEqual(hud.getStrategyIds(2), [undefined, undefined], '空列表 → null → undefined');
});

test('策略对话框：列表渲染（转义、可删除）、错误框、粘贴加载的三种结果', async () => {
  const { hud, calls } = setup({ list: [{ id: 'a', name: 'A', source: 'strategies/a.js', removable: true }, { id: 'b', name: '<b>B</b>', source: '' }], errors: [{ source: 'strategies/x.js', message: '<bad> 不是对象' }] });
  withTimers(() => $(hud, 'btn-strategies').onclick());
  assert.equal($(hud, 'dlg-backdrop').classList.contains('hidden'), false, '打开对话框');
  const lis = $(hud, 'strategy-list').children;
  assert.equal(lis.length, 2);
  assert.ok(lis[0].innerHTML.includes('<b>A</b><code>a</code><small>strategies/a.js</small>'));
  assert.deepEqual([lis[0].querySelectorAll('button').length, lis[1].querySelectorAll('button').length], [1, 0], '可删除 → 多一个按钮');
  assert.equal(lis[0].querySelector('button').textContent, '删除');
  assert.ok(lis[1].innerHTML.includes('<b>&lt;b&gt;B&lt;/b&gt;</b><code>b</code>'), '名字里的 HTML 被转义');
  const errs = $(hud, 'strategy-errors');
  assert.deepEqual([errs.classList.contains('hidden'), errs.innerHTML], [false, '<div><b>strategies/x.js</b>：&lt;bad&gt; 不是对象</div>']);
  await lis[0].querySelector('button').onclick();
  assert.deepEqual(calls, [['onRemoveStrategy', 'a']], '删除后列表重建');
  assert.equal($(hud, 'strategy-list').children[0].innerHTML.includes('<b>A</b>'), true);
  // 粘贴加载
  const code = $(hud, 'strategy-code'), err = $(hud, 'strategy-error');
  code.value = 'export default {}';
  code.dispatch('keydown', { key: 'Enter' });
  assert.equal(calls.length, 1, '只按 Enter 不触发');
  code.dispatch('keydown', { key: 'Enter', ctrlKey: true });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls[1], ['onAddStrategy', 'export default {}']);
  assert.deepEqual([err.className, err.textContent, code.value], ['ok', '已加载：粘贴机器人（已保存到本浏览器）', '']);
  const bad = setup({ addResult: { ok: false, error: '缺少 create 函数' } });
  bad.hud.$('strategy-code').value = 'x';
  bad.hud.$('dlg-load').onclick();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual([bad.hud.$('strategy-error').className, bad.hud.$('strategy-error').textContent], ['err', '缺少 create 函数']);
  assert.equal(bad.hud.$('strategy-code').value, 'x', '失败时不清空');
  bad.hud.closeStrategyDialog();
  assert.equal(bad.hud.$('dlg-backdrop').classList.contains('hidden'), true);
});

// ---------------------------------------------------------------- 事件 → 战报 / 横幅
test('onEvent roundStart：重建记分板与标签，横幅显示回合数与地图，1.8 s 后自动隐藏', () => {
  const { hud } = setup();
  const { world, match } = liveMatch();
  withTimers((timers, fire) => {
    hud.onEvent({ type: 'roundStart', round: 2, rounds: 5, mapSeed: 'abc#2', t: 0 }, match);
    assert.equal(hud.rows.length, world.teams.length);
    assert.equal(hud.labels.size, world.tanks.length);
    const table = $(hud, 'score-table');
    assert.deepEqual(table.children.map((c) => c.tagName), ['THEAD', 'TBODY']);
    assert.equal(table.children[1].children.length, world.teams.length, '每队一行');
    assert.deepEqual(table.children[1].children[0].querySelectorAll('small').map((c) => c.textContent), ['idle-0']);
    const banner = $(hud, 'banner');
    assert.deepEqual([$(hud, 'banner-title').innerHTML, $(hud, 'banner-sub').textContent], ['第 2 回合', '5 回合制 · 地图 abc#2']);
    assert.deepEqual([banner.classList.contains('hidden'), banner.classList.contains('sticky'), banner.classList.contains('pop'), $(hud, 'banner-btn').classList.contains('hidden')], [false, false, true, true]);
    assert.equal(banner.style.getPropertyValue('--c'), '#e6edf7', '没给颜色 → 默认色');
    assert.equal(timers.length, 1);
    assert.equal(timers[0].ms, 1800);
    fire(timers[0]);
    assert.equal(banner.classList.contains('hidden'), true);
  });
});

test('onEvent kill：击毁与锁圈淘汰两种文案，带队伍色与时间戳', () => {
  const { hud } = setup();
  const { world, match } = liveMatch();
  hud.onEvent({ type: 'kill', cause: 'tank', killerTeam: 0, killerName: '红队', victimTeam: 1, victimName: '蓝队', t: 65 }, match);
  hud.onEvent({ type: 'kill', cause: 'zone', killerTeam: null, killerName: null, victimTeam: 0, victimName: '红队', t: 100 }, match);
  const items = $(hud, 'log').children;
  assert.equal(items.length, 2);
  assert.equal(items[0].innerHTML, `<span class="t">01:40</span><b style="color:${RED}">红队</b> 在锁圈外被淘汰`, '新条目插在最前');
  assert.equal(items[1].innerHTML, `<span class="t">01:05</span><b style="color:${RED}">红队</b> 击毁了 <b style="color:${BLUE}">蓝队</b>`);
});

test('onEvent roundEnd：平局 / 获胜的横幅与战报文案（含超时判定原因与比分）', () => {
  const { hud } = setup();
  const { world, match } = liveMatch();
  const REASON_TIMEOUT = '时间到 · 按剩余血量判定（本回合命中不足 2 次打折）';
  withTimers((timers) => {
    match.scores = [0, 0];
    hud.onEvent({ type: 'roundEnd', winner: null, reason: 'timeout', round: 1, scores: [0, 0], t: 180 }, match);
    assert.deepEqual([$(hud, 'banner-title').innerHTML, $(hud, 'banner-sub').textContent, $(hud, 'banner').style.getPropertyValue('--c'), timers[0].ms], ['平局', REASON_TIMEOUT, '#ffb347', 2600]);
    assert.equal($(hud, 'log').children[0].innerHTML, `<span class="t">03:00</span>回合 1 平局（${REASON_TIMEOUT}）`);
    hud.onEvent({ type: 'roundEnd', winner: 1, reason: 'elimination', round: 2, scores: [0, 1], t: 42.5 }, match);
    assert.deepEqual([$(hud, 'banner-title').innerHTML, $(hud, 'banner-sub').textContent, $(hud, 'banner').style.getPropertyValue('--c')], ['蓝队 获胜', `全歼对手 · 红队0 · 蓝队1`, BLUE]);
    assert.equal($(hud, 'log').children[0].innerHTML, `<span class="t">00:42</span><b style="color:${BLUE}">蓝队</b> 赢下第 2 回合`, '时间向下取整');
    assert.equal(timers[0].cleared, true, '新横幅出现时取消上一个的隐藏定时器');
    hud.onEvent({ type: 'roundEnd', winner: 0, reason: 'custom', round: 3, scores: [1, 1], t: 1 }, match);
    assert.equal($(hud, 'banner-sub').textContent, 'custom · 红队1 · 蓝队1', '未知原因原样显示');
  });
});

test('onEvent matchEnd：冠军 / 并列夺冠横幅常驻并显示"再来一局"按钮；全员 0 分时显示"无人夺冠"', () => {
  const { hud } = setup();
  const { world, match } = liveMatch();
  withTimers((timers) => {
    hud.onEvent({ type: 'matchEnd', standings: [{ team: 0, score: 2, kills: 3 }, { team: 1, score: 1, kills: 1 }], scores: [2, 1], kills: [3, 1], t: 75 }, match);
    assert.equal($(hud, 'banner-title').innerHTML, `🏆 <b style="color:${RED}">红队</b> 夺冠`);
    assert.equal($(hud, 'banner-sub').textContent, '红队 2胜/3杀　蓝队 1胜/1杀');
    assert.deepEqual([$(hud, 'banner').classList.contains('sticky'), $(hud, 'banner-btn').classList.contains('hidden'), $(hud, 'banner-btn').textContent, $(hud, 'banner').style.getPropertyValue('--c')], [true, false, '▶ 再来一局', RED]);
    assert.equal(timers.length, 0, '常驻横幅不设定时器');
    assert.equal($(hud, 'log').children[0].innerHTML, '<span class="t">01:15</span>比赛结束：红队 2胜/3杀　蓝队 1胜/1杀', 'match.js 的 matchEnd 事件带 t（曾缺失 → 记成 00:00）');
    hud.onEvent({ type: 'matchEnd', standings: [{ team: 1, score: 1, kills: 0 }, { team: 0, score: 1, kills: 0 }] }, match);
    assert.equal($(hud, 'banner-title').innerHTML, `<b style="color:${BLUE}">蓝队</b>、<b style="color:${RED}">红队</b> 并列夺冠`, '并列时没有奖杯');
    assert.equal($(hud, 'banner').style.getPropertyValue('--c'), BLUE, '颜色取第一个并列者');
    hud.onEvent({ type: 'matchEnd', standings: [{ team: 0, score: 0, kills: 0 }, { team: 1, score: 0, kills: 0 }] }, match);
    assert.deepEqual([$(hud, 'banner-title').innerHTML, $(hud, 'banner').style.getPropertyValue('--c')], ['🤝 全场平局，无人夺冠', '#e6edf7'], '全部 0 分：没有冠军 → 明确说无人夺冠（曾是"🏆  夺冠"），颜色回落默认');
  });
});

test('onEvent error / log：转义消息、带队名与前缀；fire/hit/wallHit 等其它事件不写战报也不抛错', () => {
  const { hud } = setup();
  const { world, match } = liveMatch();
  hud.onEvent({ type: 'error', team: 0, strategy: 'mybot', message: '<b>x</b> is not defined', t: 3 }, match);
  hud.onEvent({ type: 'log', team: 1, message: '发现敌人 <5>', t: 3.9 }, match);
  const items = $(hud, 'log').children;
  assert.equal(items[1].innerHTML, `<span class="t">00:03</span><span class="err">[红队] 策略 mybot 异常：&lt;b&gt;x&lt;/b&gt; is not defined</span>`);
  assert.equal(items[0].innerHTML, `<span class="t">00:03</span><span style="color:${BLUE}">[蓝队]</span> 发现敌人 &lt;5&gt;`);
  for (const ev of [{ type: 'matchStart' }, { type: 'battleStart' }, { type: 'fire', team: 0, bid: 1 }, { type: 'hit', team: 1 }, { type: 'wallHit', team: 0, broke: true }]) hud.onEvent(ev, match);
  assert.equal($(hud, 'log').children.length, 2, '未知 / 不关心的事件没有日志');
  // 战报上限 80 条：最旧的被移除
  for (let i = 0; i < 81; i++) hud.log(`m${i}`, i);
  assert.equal(hud.logCount, 80);
  assert.equal($(hud, 'log').children.length, 80);
  assert.ok($(hud, 'log').children[0].innerHTML.includes('m80'), '最新的在最前');
  assert.ok(!$(hud, 'log').children.some((li) => li.innerHTML.endsWith('>m0')), '最旧的 m0 已移除（连同最初两条）');
  assert.ok($(hud, 'log').children[79].innerHTML.endsWith('>m1'), 'm1 是现在最旧的一条');
});

test('showBanner：标题走 innerHTML、副标题走 textContent、颜色默认值、按钮文字只在给出时更新', () => {
  const { hud } = setup();
  const b = $(hud, 'banner');
  withTimers((timers) => {
    hud.showBanner('<i>标题</i>', '<b>副标题</b>', null, 0, true, '按钮A');
    assert.deepEqual([$(hud, 'banner-title').innerHTML, $(hud, 'banner-sub').textContent, $(hud, 'banner-btn').textContent], ['<i>标题</i>', '<b>副标题</b>', '按钮A']);
    assert.equal($(hud, 'banner-sub').children.length, 0, '副标题不解析 HTML');
    assert.equal(b.style.getPropertyValue('--c'), '#e6edf7');
    assert.deepEqual([b.classList.contains('sticky'), $(hud, 'banner-btn').classList.contains('hidden')], [true, false]);
    assert.equal(timers.length, 0);
    hud.showBanner('二', '二', '#123456');
    assert.deepEqual([$(hud, 'banner-btn').textContent, b.classList.contains('sticky'), $(hud, 'banner-btn').classList.contains('hidden'), b.style.getPropertyValue('--c'), timers.length], ['按钮A', false, true, '#123456', 0], 'ms = 0 → 不自动隐藏');
    hud.showBanner('三', null, null, 1000);
    assert.equal($(hud, 'banner-sub').textContent, '');
    assert.equal(timers.length, 1);
    hud.showBanner('四', '', null, 1000);
    assert.equal(timers[0].cleared, true);
  });
});

// ---------------------------------------------------------------- 准备阶段 / 记分板 / 每帧更新
test('showIdle：未开局文案 + 常驻"准备就绪"横幅 + 当前阵容预览', () => {
  const { hud } = setup();
  hud.setStrategies([{ id: 'a', name: 'A' }, { id: 'example', name: '中性示例' }]);
  hud.teams = 3;
  withTimers((timers) => {
    hud.showIdle();
    assert.deepEqual([$(hud, 'round-info').textContent, $(hud, 'timer').textContent], ['未开始', '待开始']);
    assert.deepEqual([$(hud, 'banner-title').innerHTML, $(hud, 'banner-btn').textContent, $(hud, 'banner').classList.contains('sticky'), timers.length], ['准备就绪', '▶ 开始新一局', true, 0]);
    const table = $(hud, 'score-table');
    assert.deepEqual(table.children.map((c) => c.tagName), ['THEAD', 'TBODY']);
    const rows = table.children[1].children;
    assert.equal(rows.length, 3);
    assert.deepEqual(rows.map((r) => [r.querySelector('b').textContent, r.querySelector('small').textContent, r.querySelector('[data-f="hp"]')?.textContent ?? '—']), [['红队', 'A', '—'], ['蓝队', '中性示例', '—'], ['绿队', 'A', '—']]);
    hud.setStrategies([]);                                          // 阵容变了 → 调用方要再 refreshIdle()
    assert.equal($(hud, 'score-table').children[1].children[0].querySelector('small').textContent, 'A', 'setStrategies 本身不重画预览');
    hud.refreshIdle();
    assert.equal($(hud, 'score-table').children[1].children[0].querySelector('small').textContent, '（未选择）');
  });
});

test('buildScoreboard + update：血条百分比与配色档位、阵亡、击杀/胜场、领先标记', () => {
  const { hud } = setup();
  const { world, match } = liveMatch();
  hud.buildScoreboard(world);
  assert.deepEqual(hud.rows.map((r) => r.tagName), ['TR', 'TR']);
  assert.deepEqual(hud.rows.map((r) => r.querySelector('small').textContent), ['idle-0', 'idle-1']);
  const view = { cssScale: 10, cssOx: 5, cssOy: 7 }, state = { rounds: 3, fps: 60, labels: true };
  const t0 = tank(world, 0), t1 = tank(world, 1);
  const row = (i) => { const r = hud.rows[i]; return { fill: r.querySelector('.bar i'), hp: r.querySelector('[data-f="hp"]'), kills: r.querySelector('[data-f="kills"]'), wins: r.querySelector('[data-f="wins"]'), strat: r.querySelector('[data-f="strat"]') }; };
  const width = (i) => parseFloat(row(i).fill.style.width);                  // 源码直接拼 `${hp/maxHp*100}%`，用数值比较避开浮点尾数
  t0.hp = 60.2;
  hud.update(match, view, state);
  assert.ok(Math.abs(width(0) - 60.2) < 1e-9, `宽度 ${width(0)}% ≈ 60.2%`);
  assert.deepEqual([row(0).fill.className, row(0).hp.textContent, row(0).kills.textContent, row(0).wins.textContent, hud.rows[0].classList.contains('lead'), hud.rows[1].classList.contains('lead')], ['ok', '61', '0', '1', true, false], '血量向上取整；> 50% 为 ok');
  t0.hp = 50.5; hud.update(match, view, state);
  assert.deepEqual([width(0), row(0).fill.className], [50.5, 'ok']);
  t0.hp = 50; hud.update(match, view, state);
  assert.deepEqual([width(0), row(0).fill.className], [50, 'mid'], '恰好 50% → mid（严格大于）');
  t0.hp = 26; hud.update(match, view, state);
  assert.deepEqual([width(0), row(0).fill.className, row(0).hp.textContent], [26, 'mid', '26']);
  t0.hp = 25; hud.update(match, view, state);
  assert.deepEqual([width(0), row(0).fill.className], [25, 'low'], '恰好 25% → low');
  t0.hp = 100; hud.update(match, view, state);
  assert.deepEqual([width(0), row(0).fill.className, row(0).hp.textContent], [100, 'ok', '100']);
  t0.alive = false; t0.kills = 3; match.scores = [1, 1]; match.kills = [5, 0]; hud.update(match, view, state);
  assert.deepEqual([width(0), row(0).hp.textContent, row(0).kills.textContent, hud.rows[0].classList.contains('dead'), hud.rows[0].classList.contains('lead'), hud.rows[1].classList.contains('lead')], [0, '阵亡', '5', true, true, true], '并列领先都标 lead；击杀显示全场累计（match.kills），不是本回合的 t.kills=3');
  match.scores = [0, 0]; hud.update(match, view, state);
  assert.equal(hud.rows[0].classList.contains('lead'), false, '全是 0 分时没有领先者');
  t1.kills = 2; match.kills = [5, 7]; hud.update(match, view, state);
  assert.equal(row(1).kills.textContent, '7', '击杀列 = 全场累计');
  delete match.kills; hud.update(match, view, state);
  assert.equal(row(1).kills.textContent, '2', '没有 match.kills（旧调用方）时退回本回合的 t.kills');
  // 没有记分板行时安全跳过；world 为空直接返回
  hud.rows = [];
  assert.doesNotThrow(() => hud.update(match, view, state));
  assert.doesNotThrow(() => hud.update({ world: null }, view, state));
});

test('update：回合信息里的锁圈倒计时三种状态，计时器按世界状态与剩余时间显示', () => {
  const { hud } = setup();
  const { world, match } = liveMatch();
  hud.buildScoreboard(world);
  const view = { cssScale: 1, cssOx: 0, cssOy: 0 }, state = { rounds: 3, fps: 0, labels: false };
  const info = $(hud, 'round-info'), timer = $(hud, 'timer');
  hud.update(match, view, state);
  assert.equal(info.textContent, `第 1/3 回合 · 锁圈 ${Math.ceil(world.zone.nextT)}s 后收缩到 ${world.zone.nextR.toFixed(0)} 格`);
  assert.equal(timer.textContent, '剩余 03:00', 'timeLimit 180 − battleTime 0');
  assert.equal(timer.classList.contains('urgent'), false);
  world.zone = { ...world.zone, ramping: true, nextR: 12.4 };
  hud.update(match, view, state);
  assert.equal(info.textContent, '第 1/3 回合 · 锁圈收缩中 → 12 格');
  world.zone = { ...world.zone, ramping: false, nextT: null, r: 5 };
  hud.update(match, view, state);
  assert.equal(info.textContent, '第 1/3 回合 · 锁圈已收至 5 格');
  world.zoneEnabled = false; world.zone = world._zoneAt(0);
  hud.update(match, view, state);
  assert.equal(info.textContent, '第 1/3 回合', '锁圈关闭 → 没有后缀');
  match.round = 3; match.settings = null; state.rounds = 5;
  hud.update(match, view, state);
  assert.equal(info.textContent, '第 3/5 回合', 'settings 缺失时用 state.rounds');
  world.battleTime = 170;
  hud.update(match, view, state);
  assert.deepEqual([timer.textContent, timer.classList.contains('urgent')], ['剩余 00:10', true], '< 15 s 标红');
  world.battleTime = 165;
  hud.update(match, view, state);
  assert.equal(timer.classList.contains('urgent'), false, '恰好 15 s 不标红');
  world.state = 'countdown';
  hud.update(match, view, state);
  assert.equal(timer.textContent, '准备…');
  world.state = 'over'; match.phase = 'roundOver';
  hud.update(match, view, state);
  assert.equal(timer.textContent, '回合结束');
  match.phase = 'matchOver';
  hud.update(match, view, state);
  assert.equal(timer.textContent, '比赛结束');
  assert.equal($(hud, 'fps').textContent, '', 'state.fps = 0 与初始值相同 → 不写 DOM');
});

test('resetLabels + update：标签按视图换算位置，显示策略名与 debug.label；关闭或阵亡则隐藏', () => {
  const { hud } = setup();
  const { world, match } = liveMatch();
  hud.resetLabels(world);
  assert.equal(hud.labels.size, 2);
  assert.equal($(hud, 'labels').children.length, 2);
  const t0 = tank(world, 0), t1 = tank(world, 1);
  const view = { cssScale: 10, cssOx: 5, cssOy: 7 }, state = { rounds: 3, fps: 0, labels: true };
  hud.buildScoreboard(world);
  t0.x = 8.5; t0.y = 20.25; t0.cmd = { debug: { label: '搜索' } };
  hud.update(match, view, state);
  const L = hud.labels.get(t0.id);
  assert.equal(L.el.style.display, '');
  assert.equal(L.el.style.transform, 'translate(90.0px, 209.5px) translate(-50%, calc(-100% - 9.5px))', 'x = 世界 x × cssScale + cssOx；标签抬升 0.95 × cssScale');
  assert.equal(L.el.style.getPropertyValue('--c'), RED);
  assert.deepEqual([L.el.querySelector('b').textContent, L.s.textContent, L.em.textContent], ['红队', 'idle-0', '搜索']);
  assert.equal(hud.labels.get(t1.id).el.style.display, '');
  t0.cmd = { debug: { label: '交战' } }; hud.update(match, view, state);
  assert.equal(L.em.textContent, '交战');
  t0.cmd = null; hud.update(match, view, state);
  assert.equal(L.em.textContent, '', '没有 debug.label → 空');
  t1.alive = false; hud.update(match, view, state);
  assert.equal(hud.labels.get(t1.id).el.style.display, 'none', '阵亡隐藏');
  hud.update(match, view, { ...state, labels: false });
  assert.equal(L.el.style.display, 'none', '关闭标签层');
});

// 回归：td 不能 display:flex。以前 `td:first-child` 与 `.hp` 都是 flex 容器 → 它们不再是表格单元格，
// 浏览器把相邻的非单元格并进同一个匿名单元格，击杀/胜场整体左移一列、和表头对不上。
test('记分板：每行 4 个 td，横排内容放在单元格内部的容器里；style.css 没有把 th/td 设成 flex/grid', async () => {
  const { hud } = setup();
  hud.setStrategies([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]);
  hud.teams = 4;
  const { world } = liveMatch();
  for (const build of [() => hud.buildIdleScoreboard(), () => hud.buildScoreboard(world)]) {
    build();
    const table = $(hud, 'score-table');
    const ths = table.children[0].children[0].children;
    assert.deepEqual(ths.map((t) => [t.textContent, t.className]), [['阵营 / 策略', ''], ['血量', ''], ['击杀', 'n'], ['胜场', 'n']], '表头 4 列');
    for (const tr of table.children[1].children) {
      const tds = tr.children;
      assert.equal(tds.length, 4, '数据行也必须是 4 个 td（阵营/策略、血量、击杀、胜场）');
      assert.deepEqual(tds.map((t) => t.tagName), ['TD', 'TD', 'TD', 'TD']);
      const who = tds[0].children[0];
      assert.equal(who.className, 'who', '首列：横排容器在 td 里面，td 本身保持 table-cell');
      assert.deepEqual(who.children.map((c) => c.className), ['dot', 'tm']);
      assert.equal(tds[1].className, 'hp');
      const hpIn = tds[1].children[0];
      assert.equal(hpIn.className, 'hp-in', '血量列：横排容器在 td 里面');
      assert.deepEqual(hpIn.children.map((c) => [c.tagName, c.className]), [['DIV', 'bar'], ['SPAN', '']]);
      assert.deepEqual([tds[2].className, tds[3].className], ['n', 'n'], '击杀/胜场右对齐数值列');
    }
  }
  // CSS 守卫：任何 th/td 选择器都不能 display:flex / grid
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../../style.css', import.meta.url), 'utf8');
  for (const [, sel, body] of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    if (!/display\s*:\s*(flex|grid)\b/.test(body)) continue;
    assert.ok(!/(^|[\s,>+~])(td|th)(\b|[:.])/i.test(sel), `选择器 "${sel.trim()}" 把 th/td 设成了 flex/grid，会破坏表格列对齐`);
  }
  assert.match(css, /\.who\s*\{\s*display:\s*flex/, '.who 容器负责首列横排');
  assert.match(css, /\.hp-in\s*\{\s*display:\s*flex/, '.hp-in 容器负责血量列横排');
  assert.doesNotMatch(css, /(?:^|[\s,}])\.hp\s*\{[^}]*display\s*:\s*(?:flex|grid)/m, '.hp 用在 td 上，不能再把它设成 flex 容器');
  // 血条不能缩成一小截：血量列吃掉剩余宽度 + 血条有最小宽度
  assert.match(css, /#score-table td\.hp\s*\{[^}]*width:\s*100%/, '血量列应吃掉表格剩余宽度');
  assert.match(css, /\.hp \.bar\s*\{[^}]*min-width:\s*\d+px/, '血条应有最小宽度');
});
