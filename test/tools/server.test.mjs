// server.mjs：零依赖静态服务器——策略清单接口、静态文件与 MIME、404、路径穿越防护、生命周期
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, connect } from 'node:net';
import { once } from 'node:events';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const OFFICIAL_FILES = ['demo-attack.js', 'demo-defense.js', 'example.js'];

/** 向系统要一个当前空闲的端口（server.mjs 的端口参数为 0 时会回落到 8080，所以不能用它） */
const freePort = () => new Promise((res, rej) => {
  const s = createServer();
  s.once('error', rej);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); });
});

// 本文件启动过的所有 server 子进程：文件级 after 里统一杀掉并等待退出（用例失败也不会留下孤儿进程）
const children = [];
after(async () => { for (const c of children) { if (c.exitCode === null && c.signalCode === null) c.kill('SIGTERM'); await exited(c); } });
function exited(child) { return child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : once(child, 'exit'); }

/** 启动 server.mjs <port>，等它打印"已启动" */
async function startServer(port) {
  const child = spawn(process.execPath, ['server.mjs', String(port)], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  let out = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => { out += d; });
  const t0 = Date.now();
  while (!out.includes('已启动')) {
    if (child.exitCode !== null) throw new Error(`server 提前退出（code ${child.exitCode}）：${out}`);
    if (Date.now() - t0 > 4000) throw new Error('等待 server listen 超时');
    await new Promise((r) => setTimeout(r, 20));
  }
  return { child, out, base: `http://127.0.0.1:${port}` };
}

/** 绕过 fetch 的 URL 规范化，按原样发送请求行（用于 ../ 与 %2e%2e 这类路径）。用 HTTP/1.0 让响应不带 chunked 分块 */
function rawRequest(port, rawPath) {
  return new Promise((res, rej) => {
    const sock = connect(port, '127.0.0.1', () => { sock.write(`GET ${rawPath} HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n`); });
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('data', (d) => { buf += d; });
    sock.on('error', () => res({ status: 0, head: '', body: '' }));
    sock.on('end', () => {
      const idx = buf.indexOf('\r\n\r\n');
      const head = idx >= 0 ? buf.slice(0, idx) : buf;
      const body = idx >= 0 ? buf.slice(idx + 4) : '';
      const status = Number((head.match(/^HTTP\/1\.\d (\d+)/) || [])[1]) || 0;   // 没有响应（进程崩溃）→ 0
      res({ status, head, body });
    });
    sock.setTimeout(2000, () => { sock.destroy(); res({ status: 0, head: '', body: '' }); });
  });
}

let srv, manifest;
test('server：启动后打印访问地址，等待 listen 完成', { timeout: 5000 }, async () => {
  srv = await startServer(await freePort());
  assert.match(srv.out, new RegExp(`TankBench 已启动: http://127\\.0\\.0\\.1:${new URL(srv.base).port}/`));
});

test('server：GET /__strategies 返回策略清单 JSON（含三个官方策略，按文件名排序）', { timeout: 5000 }, async () => {
  const r = await fetch(`${srv.base}/__strategies`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /^application\/json/);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  manifest = await r.json();
  assert.ok(Array.isArray(manifest));
  const files = manifest.map((x) => x.file);
  for (const f of OFFICIAL_FILES) assert.ok(files.includes(f), `清单应包含 ${f}`);
  assert.deepEqual(files, [...files].sort());
  for (const x of manifest) {
    assert.match(x.file, /\.js$/);
    assert.ok(x.url === `/strategies/${encodeURIComponent(x.file)}` || x.url === `/third-party/${encodeURIComponent(x.file)}`, `来源应显现在 url 里：${x.url}`);
    assert.equal(typeof x.mtime, 'number');
  }
  assert.deepEqual(files.filter((f) => !OFFICIAL_FILES.includes(f)).length, manifest.filter((x) => x.url.startsWith('/third-party/')).length, 'strategies/ 里除官方外不应有别的（kit 安装的会临时出现；第三方的在 third-party/）');
});

test('server：GET /strategies/manifest.json 与 /__strategies 是同一份清单', { timeout: 5000 }, async () => {
  const r = await fetch(`${srv.base}/strategies/manifest.json`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /^application\/json/);
  assert.deepEqual(await r.json(), manifest);
});

test('server：GET / 返回 index.html（text/html）', { timeout: 5000 }, async () => {
  const r = await fetch(`${srv.base}/`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /^text\/html/);
  const html = await r.text();
  assert.match(html, /<html/i);
  assert.match(html, /<\/html>/i);
});

test('server：静态 JS 以 text/javascript 返回（源码与策略文件）', { timeout: 5000 }, async () => {
  for (const path of ['/src/engine/world.js', '/src/engine/config.js', '/strategies/example.js']) {
    const r = await fetch(`${srv.base}${path}`);
    assert.equal(r.status, 200, path);
    assert.match(r.headers.get('content-type'), /^text\/javascript; charset=utf-8$/);
    assert.match(await r.text(), /\bexport\b/);
  }
});

test('server：未知路径 → 404（text/plain，正文 "404 <路径>"）', { timeout: 5000 }, async () => {
  const r = await fetch(`${srv.base}/nope.xyz`);
  assert.equal(r.status, 404);
  assert.match(r.headers.get('content-type'), /^text\/plain/);
  assert.equal(await r.text(), '404 /nope.xyz');
});

test('server：路径穿越（原始 ../ 与 %2e%2e 编码）不能拿到仓库外文件 → 404', { timeout: 5000 }, async () => {
  const port = Number(new URL(srv.base).port);
  for (const p of ['/../../etc/passwd', '/%2e%2e/%2e%2e/etc/passwd', '/..%2f..%2fetc/passwd', '/%2e%2e%2f%2e%2e%2fetc%2fpasswd']) {
    const r = await rawRequest(port, p);
    assert.equal(r.status, 404, `${p} 应被解析到仓库内不存在的路径 → 404`);
    assert.match(r.body, /^404 /);
    assert.equal(/root:[x*]:0:0:/.test(r.body), false, '不能返回 /etc/passwd 内容');
  }
});

test('server：用完杀掉子进程后能正常退出', { timeout: 5000 }, async () => {
  assert.equal(srv.child.exitCode, null, '前面的用例期间 server 应一直存活');
  srv.child.kill('SIGTERM');
  await exited(srv.child);
  assert.equal(srv.child.signalCode, 'SIGTERM', '被信号终止的子进程：signalCode 记录信号');
  assert.equal(srv.child.exitCode, null, '被信号终止时 exitCode 保持 null');
});

// 回归：server.mjs 曾在 decodeURIComponent(url.pathname) 对畸形编码（如 "/%"）抛 URIError 时未捕获
// → unhandled rejection → 进程以 code 1 退出。现在 handler 的任何异常都变成 400 响应。
test('server：畸形百分号编码（GET /%）应返回 4xx 且进程不崩溃', { timeout: 5000 }, async () => {
  const port = await freePort();
  const s = await startServer(port);
  const r = await rawRequest(port, '/%');
  assert.ok(r.status >= 400 && r.status < 500, `应返回 4xx，实际 ${r.status || '无响应'}`);
  assert.equal(s.child.exitCode, null, '服务器不应退出');
  const ok = await fetch(`${s.base}/`);
  assert.equal(ok.status, 200, '之后仍应正常服务');
});

// third-party/：顶层 *.js 进页面清单（url 前缀 /third-party/），子目录不加载；kit 看不到它
test('server：third-party/ 顶层策略进清单、子目录不加载；strategy-kit 的 list.mjs 与 id 解析都看不到它', { timeout: 8000 }, async () => {
  const tp = join(ROOT, 'third-party'), sub = join(tp, 'zz-src-probe');
  const probe = join(tp, 'zz-tp-probe.js');
  const { writeFileSync, mkdirSync, rmSync, existsSync } = await import('node:fs');
  const { spawnSync } = await import('node:child_process');
  mkdirSync(sub, { recursive: true });
  writeFileSync(probe, `export default { id: 'zz-tp-probe', name: '第三方探针', create() { return { decide() { return {}; } }; } };\n`);
  writeFileSync(join(sub, 'hidden.js'), `export default { id: 'zz-hidden', name: '不应加载', create() { return { decide() { return {}; } }; } };\n`);
  const s2 = await startServer(await freePort());            // 前面的用例已经把 srv 杀掉了：自己起一个
  try {
    const list = await (await fetch(`${s2.base}/__strategies`)).json();
    const e = list.find((x) => x.file === 'zz-tp-probe.js');
    assert.ok(e, '顶层文件应出现在清单里');
    assert.equal(e.url, '/third-party/zz-tp-probe.js');
    assert.ok(!list.some((x) => x.file === 'hidden.js'), '子目录里的文件不加载');
    const r = await fetch(`${s2.base}${e.url}`);
    assert.equal(r.status, 200, '静态服务能取到它');
    assert.match(r.headers.get('content-type'), /javascript/);
    assert.equal((await fetch(`${s2.base}/third-party/zz-src-probe/hidden.js`)).status, 200, '子目录文件静态可访问，只是不进清单');
    // kit：list.mjs 不列出；按 id 解析不到
    const listed = JSON.parse(spawnSync(process.execPath, [join(ROOT, 'strategy-kit', 'list.mjs'), '--json'], { encoding: 'utf8', cwd: ROOT }).stdout);
    assert.ok(!listed.some((x) => /third-party/.test(x.file ?? '')), `list.mjs 不应列出第三方策略：${JSON.stringify(listed.filter((x) => /third-party/.test(x.file ?? '')))}`);
    const { resolveStrategyPath } = await import('../../strategy-kit/lib/eval.mjs');
    assert.equal(existsSync(resolveStrategyPath('zz-tp-probe')), false, '按 id 解析不到（--vs zz-tp-probe 对 kit 来说不存在）');
  } finally {
    s2.child.kill('SIGTERM');
    await exited(s2.child);
    rmSync(probe, { force: true });
    rmSync(sub, { recursive: true, force: true });
  }
});
