// 零依赖静态服务器：提供游戏页面，并列举策略文件夹里的策略供页面自动发现。
// 用法：node server.mjs [端口]   （默认 8080；也可用环境变量 PORT）
// 策略来源（都只取顶层 *.js，不递归子目录）：
//   strategies/    官方三策略 + 通过 strategy-kit/check.mjs --install 安装的策略
//   third-party/   第三方策略：页面可以选用，但 strategy-kit 的 list.mjs 不扫描它、按 id 也解析不到
//                  （只读 kit 的 AI 看不到它们，不会把它们纳入训练对手池）；子目录（如 third-party/<来源>/）放工作文件，页面也不加载
import { createServer } from 'node:http';
import { readFile, readdir, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const STRATEGY_DIR = join(ROOT, 'strategies');
const STRATEGY_DIRS = [['strategies', '/strategies'], ['third-party', '/third-party']];
const PORT = Number(process.argv[2] || process.env.PORT || 8080);
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};

async function listStrategies() {
  const out = [];
  for (const [dir, base] of STRATEGY_DIRS) {
    const abs = join(ROOT, dir);
    let names;
    try { names = (await readdir(abs)).filter((f) => f.endsWith('.js')); } catch { continue; }   // 目录不存在就跳过
    for (const file of names) {
      const s = await stat(join(abs, file)).catch(() => null);
      if (!s || !s.isFile()) continue;
      out.push({ file, url: `${base}/${encodeURIComponent(file)}`, mtime: Math.round(s.mtimeMs) });
    }
  }
  return out.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

// 请求处理里的任何异常（典型：畸形百分号编码让 decodeURIComponent 抛 URIError）都要变成 4xx 响应，
// 而不是让未处理的 rejection 把整个进程带崩
const server = createServer((req, res) => {
  handle(req, res).catch((e) => {
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('400 ' + ((e && e.message) || String(e)));
  });
});

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/__strategies' || url.pathname === '/strategies/manifest.json') {
    const body = JSON.stringify(await listStrategies());
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(body);
    return;
  }
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  const target = resolve(join(ROOT, normalize(pathname)));
  if (!target.startsWith(ROOT.endsWith(sep) ? ROOT : ROOT + sep)) {
    res.writeHead(403); res.end('forbidden'); return;
  }
  try {
    const data = await readFile(target);
    res.writeHead(200, { 'content-type': MIME[extname(target).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(data);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('404 ' + pathname);
  }
}

server.listen(PORT, '127.0.0.1', () => {
  console.log(`TankBench 已启动: http://127.0.0.1:${PORT}/`);
  console.log(`策略文件夹: ${STRATEGY_DIR}（kit 安装的）  ${join(ROOT, 'third-party')}（第三方的；子目录不加载）  放入 .js 文件后刷新页面即可发现`);
});
