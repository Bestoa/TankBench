// 零依赖静态服务器：提供游戏页面，并列举 strategies/ 文件夹里的策略供页面自动发现。
// 用法：node server.mjs [端口]   （默认 8080；也可用环境变量 PORT）
import { createServer } from 'node:http';
import { readFile, readdir, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const STRATEGY_DIR = join(ROOT, 'strategies');
const PORT = Number(process.argv[2] || process.env.PORT || 8080);
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.md': 'text/markdown; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};

async function listStrategies() {
  try {
    const names = (await readdir(STRATEGY_DIR)).filter((f) => f.endsWith('.js')).sort();
    const out = [];
    for (const file of names) {
      const full = join(STRATEGY_DIR, file);
      const s = await stat(full);
      out.push({ file, url: `/strategies/${encodeURIComponent(file)}`, mtime: Math.round(s.mtimeMs) });
    }
    return out;
  } catch {
    return [];
  }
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
  console.log(`坦克大战已启动: http://127.0.0.1:${PORT}/`);
  console.log(`策略文件夹: ${STRATEGY_DIR}  (放入 .js 文件后刷新页面即可发现)`);
});
