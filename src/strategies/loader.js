// 策略加载器：全部策略都来自 strategies/ 文件夹（官方 Demo、示例与用户策略一视同仁），
// 由 server.mjs 的 /__strategies 接口自动发现；其它静态服务器则退回读取 strategies/manifest.json；
// 另外支持页面里粘贴的策略（localStorage）。
export const CUSTOM_STORE_KEY = 'tankbattle.customStrategies';
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/i;

/**
 * 校验一个策略模块是否符合规范，返回规范化后的策略对象；不符合则抛出带说明的错误
 * @param {object} mod 动态 import 得到的模块（取 .default）
 * @param {string} source 来源描述，用于错误信息
 */
export function validateStrategy(mod, source = 'strategy') {
  const s = mod && mod.default !== undefined ? mod.default : mod;
  if (!s || typeof s !== 'object') throw new Error(`${source}: 必须默认导出一个对象 { id, name, description, create }`);
  if (typeof s.id !== 'string' || !ID_RE.test(s.id)) throw new Error(`${source}: id 必须是 1~32 位字母、数字、_ 或 -`);
  if (typeof s.name !== 'string' || !s.name.trim()) throw new Error(`${source}: 缺少字符串 name`);
  if (typeof s.create !== 'function') throw new Error(`${source}: 缺少 create(api) 函数`);
  // 用"假 api"试跑一次 create，只验证返回结构
  const dummy = new Proxy({}, {
    get: (_, k) => {
      if (k === 'arena') return { w: 32, h: 32 };
      if (k === 'config') return {};
      if (k === 'rng') return { float: () => 0, int: () => 0, pick: (a) => a[0], chance: () => false, sign: () => 1 };
      return () => ({ turn: 0, throttle: 0, arrived: true, target: null });
    },
    has: () => true,
  });
  const brain = s.create(dummy);
  if (!brain || typeof brain.decide !== 'function') throw new Error(`${source}: create(api) 必须返回带 decide(obs) 方法的对象`);
  return { id: s.id, name: s.name.trim(), description: String(s.description || ''), create: s.create, source };
}

export const strategyFromCode = (code) => {
  const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  return import(url).finally(() => setTimeout(() => URL.revokeObjectURL(url), 60000));
};

export function loadCustomStrategies() {
  try { return JSON.parse(localStorage.getItem(CUSTOM_STORE_KEY) || '[]'); } catch { return []; }
}
export function saveCustomStrategies(list) {
  localStorage.setItem(CUSTOM_STORE_KEY, JSON.stringify(list));
}

/** 列出 strategies/ 文件夹：优先发现接口，其次静态清单 */
export async function discoverStrategyFiles() {
  try {
    const r = await fetch('/__strategies', { cache: 'no-store' });
    if (r.ok) return { files: await r.json(), via: 'server' };
  } catch { /* 无发现服务 */ }
  try {
    const r = await fetch('/strategies/manifest.json', { cache: 'no-store' });
    if (r.ok) return { files: await r.json(), via: 'manifest' };
  } catch { /* 无清单 */ }
  return { files: [], via: 'none' };
}

/**
 * 加载全部可用策略（浏览器）
 * @returns {Promise<{list: object[], errors: {source:string, message:string}[], via: string}>}
 */
export async function loadStrategies() {
  const byId = new Map();
  const errors = [];
  const { files, via } = await discoverStrategyFiles();
  for (const f of files) {
    try {
      const mod = await import(`${f.url}?t=${f.mtime ?? Date.now()}`);
      const s = validateStrategy(mod, `strategies/${f.file}`);
      byId.set(s.id, s);
    } catch (e) {
      errors.push({ source: `strategies/${f.file}`, message: (e && e.message) || String(e) });
    }
  }
  // 页面里粘贴保存的策略
  for (const c of loadCustomStrategies()) {
    try {
      const mod = await strategyFromCode(c.code);
      const s = validateStrategy(mod, '浏览器粘贴');
      byId.set(s.id, s);
    } catch (e) {
      errors.push({ source: `浏览器粘贴:${c.id}`, message: (e && e.message) || String(e) });
    }
  }
  return { list: [...byId.values()], errors, via };
}
