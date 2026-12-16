// 极简命令行解析：区分「带值选项 / 开关 / 位置参数」，四个脚本共用。
// 之前各脚本用"下一个 token 不以 -- 开头就当它的值"来猜，于是 --duel a.js b.js 里的 a.js 被当成 --duel 的值而丢失。
export function parseArgs(argv, { value = [], bool = [] } = {}) {
  const opts = {}, files = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const hasValue = value.includes(k) && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--');
      opts[k] = hasValue ? argv[++i] : true;
    } else files.push(a);
  }
  // 写错名字的开关（既不在 value 也不在 bool 里）按开关处理；这里不报错，由各脚本决定是否提示
  for (const k of Object.keys(opts)) if (!value.includes(k) && !bool.includes(k)) opts[k] = true;
  return { opts, files };
}

/** 逗号分隔的对手列表 → 数组；没有则 null */
export function parseVs(raw) {
  if (raw === undefined || raw === null || raw === false) return null;
  const list = String(raw).split(',').map((s) => s.trim()).filter(Boolean);
  return list.length ? list : null;
}
