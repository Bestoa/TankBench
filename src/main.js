// 入口：加载策略 → 进入准备阶段（不自动开局，等玩家配好阵容点「开始新一局」）→ 后台初始化 WebGPU，就绪后无缝切换
import { STEP, CONFIG, DEFAULT_STRATEGY_ID } from './engine/config.js';
import { arenaSizeFor } from './engine/map.js';
import { Match } from './engine/match.js';
import { loadStrategies, validateStrategy, strategyFromCode, loadCustomStrategies, saveCustomStrategies } from './strategies/loader.js';
import { Renderer } from './render/renderer.js';
import { Canvas2DRenderer } from './render/canvas2d.js';
import { HUD } from './ui/hud.js';

const state = {
  teams: 4,
  rounds: 5,
  speed: 1,
  paused: false,
  seedText: '',
  seed: '',
  intent: true,
  labels: true,
  particles: true,
  zone: true,
  fps: 0,
};
const desiredIds = new Array(8).fill(null); // URL 参数指定的初始选择

// URL 参数：?teams=2&rounds=3&speed=4&seed=abc&strategies=mybot,example&autostart=1（autostart 跳过准备阶段，工具/截图用）
const qs = new URLSearchParams(location.search);
if (qs.has('teams')) state.teams = Math.min(8, Math.max(2, Number(qs.get('teams')) || 4));
if (qs.has('rounds')) state.rounds = Number(qs.get('rounds')) || 5;
if (qs.has('speed')) state.speed = Number(qs.get('speed')) || 1;
if (qs.has('seed')) state.seedText = qs.get('seed');
if (qs.has('zone')) state.zone = !/^(0|false|off)$/i.test(qs.get('zone'));
if (qs.has('strategies')) qs.get('strategies').split(',').forEach((id, i) => { desiredIds[i] = id; });

let hud = null;
let match = null;                   // match.world 为 null = 还没开过局（准备阶段）
let pendingStart = false;           // 点了「开始」但当时没有策略：策略加载后自动开局
let registry = new Map();          // id → 策略对象（原地更新）
let strategyErrors = [];
let c2d = null, webgpu = null, active = null, webgpuBusy = false;
const canvasGpu = document.getElementById('gpu');
const canvasC2d = document.getElementById('c2d');
const randomSeed = () => Math.random().toString(36).slice(2, 8);

const getSettings = () => ({
  teams: state.teams,
  strategyIds: hud.getStrategyIds(state.teams).map((id) => (registry.get(id) ? id : DEFAULT_STRATEGY_ID)),
  rounds: state.rounds,
  seed: state.seed,
});

function startMatch() {
  if (!registry.size) {
    pendingStart = true;
    hud.setNotice('strategies', '未发现任何策略：请用 npm start 启动游戏（自动扫描 strategies/ 文件夹），或在「➕ 策略」里粘贴一个。');
    return;
  }
  pendingStart = false;
  hud.setNotice('strategies', null);
  state.seed = state.seedText || randomSeed();
  state.paused = false;
  hud.setPaused(false);
  match.start();
}
const isRunning = () => !!match?.world;   // 开过局之后 world 一直存在（含回合间歇/结束）

/** 把加载好的策略应用到下拉框，并让正在比赛的世界跟着更新 */
function applyStrategies(list, errors) {
  registry.clear();
  for (const s of list) registry.set(s.id, s);
  strategyErrors = errors;
  hud.setStrategies(list, desiredIds);
  desiredIds.fill(null);
  syncLiveStrategies();
  if (pendingStart && registry.size) startMatch();   // 玩家点过「开始」但当时没策略：现在有了就开
}

function syncLiveStrategies() {
  if (!match?.world) return;
  match.world.teams.forEach((tm, i) => {
    const id = hud.strategyIds[i];
    const s = registry.get(id);
    if (s && tm.strategy.id !== id) match.world.setStrategy(i, s);
  });
}

// ---------------------------------------------------------------- WebGPU（渐进增强）
async function tryWebGPU() {
  if (webgpuBusy || webgpu) return;
  webgpuBusy = true;
  hud.setGpuNotice(null);
  try {
    const r = await Renderer.create(canvasGpu, (s) => hud.setGpuInfo(`${s}…（当前用 Canvas2D 渲染）`));
    webgpu = r;
    active = r;
    canvasC2d.classList.add('hidden');
    canvasGpu.classList.remove('hidden');
    const info = r.info || {};
    const desc = [info.vendor, info.architecture].filter(Boolean).join(' ');
    hud.setGpuInfo(`WebGPU 就绪 · ${desc || 'GPU'} · ${r.dpr}x`);
    r.device.lost.then((m) => {
      if (m.reason === 'destroyed' || !webgpu) return;
      webgpu = null; active = c2d;
      canvasGpu.classList.add('hidden'); canvasC2d.classList.remove('hidden');
      hud.setGpuInfo('WebGPU 设备丢失，已退回 Canvas2D', true);
      hud.setGpuNotice(`GPU 设备丢失：${m.message}。已退回 Canvas2D 渲染。`);
    });
  } catch (e) {
    hud.setGpuInfo(`WebGPU 不可用：${e.message}`, true);
    hud.setGpuNotice(`WebGPU 不可用：${e.message} 当前使用 Canvas2D 渲染（画面功能相同，性能略低）。`);
    console.warn('[WebGPU 初始化失败]', e);
  } finally {
    webgpuBusy = false;
  }
}

// ---------------------------------------------------------------- HUD 回调
const handlers = {
  onStart: () => startMatch(),
  onPause: () => { if (!isRunning()) return; state.paused = !state.paused; hud.setPaused(state.paused); },
  onNewMap: () => { if (!isRunning()) return; match.restartRound(); state.paused = false; hud.setPaused(false); },
  onSpeed: (v) => { state.speed = v; },
  // 准备阶段改阵营数 / 回合数 / 策略：只更新界面，不开局；比赛进行中改则重开（与之前一致）
  onTeams: (n) => { state.teams = n; hud.buildTeamRows(n); if (isRunning()) startMatch(); else hud.refreshIdle(); },
  onRounds: (n) => { state.rounds = n; if (isRunning()) startMatch(); },
  onSeed: (s) => { state.seedText = s; },
  onStrategy: (team, id) => { hud.strategyIds[team] = id; if (isRunning()) syncLiveStrategies(); else hud.refreshIdle(); },
  onOverlay: (key, v) => { state[key] = v; },
  onRetryWebGPU: () => tryWebGPU(),
  onListStrategies: () => [...registry.values()].map((s) => ({ id: s.id, name: s.name, source: s.source, removable: s.source === '浏览器粘贴' })),
  onStrategyErrors: () => strategyErrors,
  onAddStrategy: async (code) => {
    if (!code || !code.trim()) return { ok: false, error: '代码为空' };
    let s;
    try {
      const mod = await strategyFromCode(code);
      s = validateStrategy(mod, '浏览器粘贴');
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e) };
    }
    const customs = loadCustomStrategies().filter((c) => c.id !== s.id);
    customs.push({ id: s.id, name: s.name, code });
    saveCustomStrategies(customs);
    const merged = [...registry.values()].filter((x) => x.id !== s.id);
    merged.push(s);
    applyStrategies(merged, strategyErrors);
    return { ok: true, name: s.name };
  },
  onRemoveStrategy: async (id) => {
    saveCustomStrategies(loadCustomStrategies().filter((c) => c.id !== id));
    const loaded = await loadStrategies();
    applyStrategies(loaded.list, loaded.errors);
  },
};

// ---------------------------------------------------------------- 启动
async function boot() {
  hud = new HUD(document, { strategies: [], handlers });
  hud.teams = state.teams;
  hud.setSpeed(state.speed);
  hud.setRounds(state.rounds);
  if (state.seedText) hud.$('seed').value = state.seedText;
  hud.setGpuInfo('正在加载策略…');
  document.getElementById('ck-zone').checked = state.zone;

  const loaded = await loadStrategies();
  applyStrategies(loaded.list, loaded.errors);

  match = new Match(getSettings, registry);
  match.onEvent = (ev) => hud.onEvent(ev, match);

  // 先用 Canvas2D 跑起来，WebGPU 在后台初始化
  c2d = new Canvas2DRenderer(canvasC2d);
  active = c2d;
  hud.setGpuInfo('WebGPU 初始化中…（当前用 Canvas2D 渲染）');

  let last = performance.now();
  let acc = 0;
  let fpsAcc = 0, fpsN = 0;
  let inset = { left: 16, right: 16, top: 12, bottom: 12 };
  let insetT = 0;
  // 准备阶段的空场地（只有地面网格，没有墙/坦克），按阵营数决定尺寸
  let idle = { n: 0, world: null };
  const idleWorld = () => {
    const n = arenaSizeFor(state.teams);
    if (idle.n !== n) idle = { n, world: { w: n, h: n, cells: new Uint8Array(n * n), brickHp: null, tanks: [], bullets: [], particles: [] } };
    return idle.world;
  };
  const measureInset = () => {
    const r = (id) => document.getElementById(id).getBoundingClientRect();
    const lc = r('left-col'), sc = r('panel-score');
    const narrow = window.innerWidth < 900;
    inset = {
      left: narrow ? 12 : lc.right + 12,
      right: narrow ? 12 : window.innerWidth - sc.left + 12,
      top: 12,
      bottom: 12,
    };
  };
  measureInset();

  function frame(now) {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    fpsAcc += dt; fpsN++;
    if (fpsAcc >= 0.5) { state.fps = Math.round(fpsN / fpsAcc); fpsAcc = 0; fpsN = 0; hud.setFps(state.fps); }
    const world = match.world;
    if (!world) {
      // 准备阶段：只画空地面，不开局
      insetT += dt;
      if (insetT > 0.5) { insetT = 0; measureInset(); }
      const iw = idleWorld();
      iw.zone = { x: iw.w / 2, y: iw.h / 2, r: Math.hypot(iw.w, iw.h) / 2, nextR: 0, nextT: null, ramping: false, active: false };
      const view = active.computeView(iw.w, iw.h, inset);
      active.render(iw, view, { intent: false, particles: false, time: now / 1000 });
      requestAnimationFrame(frame);
      return;
    }
    if (!state.paused) {
      acc += dt * state.speed;
      let n = 0;
      while (acc >= STEP && n < 40) { match.step(STEP); acc -= STEP; n++; }
      if (n >= 40) acc = 0;
    }
    insetT += dt;
    if (insetT > 0.5) { insetT = 0; measureInset(); }
    const view = active.computeView(world.w, world.h, inset);
    active.render(world, view, { intent: state.intent, particles: state.particles, time: now / 1000 });
    if (world.zoneEnabled !== state.zone) world.zoneEnabled = state.zone;
    hud.update(match, view, state);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  hud.showIdle();                                   // 准备阶段：等玩家配好阵容再点「开始新一局」
  if (qs.has('autostart')) startMatch();           // ?autostart=1 跳过准备阶段（工具 / 截图用）
  tryWebGPU();
}

window.addEventListener('resize', () => { c2d?.resize(); webgpu?.resize(); });

// 键盘快捷键
window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') return;
  switch (e.code) {
    case 'Space': e.preventDefault(); handlers.onPause(); break;
    case 'KeyN': handlers.onNewMap(); break;
    case 'Enter': startMatch(); break;
    case 'Escape': hud.closeStrategyDialog(); break;
    case 'Digit1': case 'Digit2': case 'Digit3': case 'Digit4': case 'Digit5': {
      const v = [0.5, 1, 2, 4, 8][Number(e.code.slice(5)) - 1];
      state.speed = v; hud.setSpeed(v); break;
    }
    case 'KeyI': state.intent = !state.intent; document.getElementById('ck-intent').checked = state.intent; break;
    case 'KeyL': state.labels = !state.labels; document.getElementById('ck-labels').checked = state.labels; break;
    case 'KeyP': state.particles = !state.particles; document.getElementById('ck-particles').checked = state.particles; break;
    case 'KeyZ': state.zone = !state.zone; document.getElementById('ck-zone').checked = state.zone; match.world && (match.world.zoneEnabled = state.zone); break;
    default: break;
  }
});
document.addEventListener('keydown', (e) => { if (e.code === 'Space' && e.target.tagName === 'BUTTON') e.preventDefault(); });

boot().catch((e) => {
  console.error(e);
  const fb = document.getElementById('fallback');
  fb.innerHTML = `<div class="box"><h1>初始化失败</h1><p>${(e && e.message) || e}</p></div>`;
  fb.classList.remove('hidden');
});
