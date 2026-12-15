// 工具脚本共用：按"文件路径 或 strategies/ 下的文件名/策略 id"加载并校验策略
import { pathToFileURL } from 'node:url';
import { existsSync, statSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateStrategy } from '../../src/strategies/loader.js';

export const STRATEGY_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../strategies');
export const OFFICIAL = ['demo-attack', 'demo-defense', 'example'];

/**
 * @param {string} spec 文件路径，或 strategies/ 下的文件名 / 策略 id（可省略 .js）
 */
export async function loadStrategySpec(spec, { quiet = false } = {}) {
  const candidates = [spec, resolve(STRATEGY_DIR, spec), resolve(STRATEGY_DIR, `${spec}.js`)];
  const file = candidates.find((c) => existsSync(c) && statSync(c).isFile());
  if (!file) {
    throw new Error(`找不到策略 "${spec}"（可写文件路径，或 strategies/ 里的文件名/策略 id，如 ${OFFICIAL.join(' / ')}）`);
  }
  const mod = await import(pathToFileURL(file).href);
  const s = validateStrategy(mod, file);
  if (!quiet) console.log(`已加载 ${file}: id="${s.id}" name="${s.name}"${s.description ? ' — ' + s.description : ''}`);
  return s;
}
