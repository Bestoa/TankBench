// 用 Chrome DevTools 协议做端到端验证：加载页面、等待、收集异常/控制台、导出 HUD 状态、截图
// 用法：node tools/cdp-check.mjs [url] [waitMs] [outPng]
//       页面默认停在准备阶段（不自动开局）；本脚本默认加 ?autostart=1 让比赛跑起来再检查。
//       IDLE=1 时不加 autostart，改为检查准备阶段：横幅「准备就绪」、记分板预览阵容、没有开局。
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import http from 'node:http';

const IDLE = !!process.env.IDLE;
const url = process.argv[2] || (IDLE ? 'http://127.0.0.1:8080/index.html' : 'http://127.0.0.1:8080/index.html?autostart=1');
const waitMs = Number(process.argv[3]) || 9000;
const outPng = process.argv[4] || '.verify/shot.png';
const port = 9333 + Math.floor(Math.random() * 500);
const W = process.env.W || '1400', H = process.env.H || '900', SCALE = process.env.SCALE || '1';

const chrome = spawn('google-chrome', [
  '--headless=new', '--no-sandbox', '--disable-gpu-sandbox', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
  '--use-angle=swiftshader', '--use-webgpu-adapter=swiftshader', '--enable-features=Vulkan', '--use-vulkan=swiftshader',
  `--remote-debugging-port=${port}`, `--window-size=${W},${H}`, `--force-device-scale-factor=${SCALE}`, '--hide-scrollbars', 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });
let stderr = '';
chrome.stderr.on('data', (d) => { stderr += d; });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getWs() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json`);
      const list = await r.json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* retry */ }
    await sleep(200);
  }
  throw new Error('无法连接 Chrome 调试端口');
}

let failed = 0;
/** 先确认页面能访问：服务没起时 Chrome 会打开错误页，后面的状态检查只会得到 "Cannot read properties of undefined (reading 'gpu')" 这种看不懂的报错 */
function probe(u) {
  return new Promise((res) => {
    let req;
    try { req = http.get(u, (r) => { r.resume(); res(r.statusCode || 0); }); }
    catch { res(0); return; }
    req.setTimeout(3000, () => { req.destroy(); res(0); });
    req.on('error', () => res(0));
  });
}
try {
  if (/^https?:/.test(url)) {
    const code = await probe(url);
    if (!code) {
      console.error(`无法访问 ${url}：页面服务没有在跑。先执行 npm start（或 node server.mjs 8080），再重试本脚本。`);
      process.exit(3);
    }
  }
  const wsUrl = await getWs();
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pending = new Map();
  const events = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    else if (msg.method) events.push(msg);
  };
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true });
    if (r.result?.exceptionDetails) {
      throw new Error('页面脚本抛出异常：' + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text || '未知错误'));
    }
    return r.result?.result?.value;
  };

  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.enable');
  if (process.env.NOGPU) {
    // 模拟不支持 WebGPU 的浏览器
    await send('Page.addScriptToEvaluateOnNewDocument', { source: "Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true });" });
  }
  await send('Page.navigate', { url });
  await sleep(waitMs);

  // 可选：模拟"粘贴添加策略"流程（PASTE=文件路径）
  if (process.env.PASTE) {
    const code = readFileSync(process.env.PASTE, 'utf8');
    await evalJs(`document.getElementById('btn-strategies').click()`);
    await sleep(200);
    await evalJs(`(() => { const t = document.getElementById('strategy-code'); t.value = ${JSON.stringify(code)}; document.getElementById('dlg-load').click(); })()`);
    await sleep(2500);
    const r = await evalJs(`({ error: document.getElementById('strategy-error').textContent, options: [...document.querySelectorAll('#team-list select')][0] ? [...document.querySelectorAll('#team-list select')[0].options].map((o) => o.value) : [], list: [...document.querySelectorAll('#strategy-list li')].map((e) => e.textContent) })`);
    console.log('粘贴流程:', JSON.stringify(r));
    if (!r.error.startsWith('已加载')) failed++;
    if (!r.options.includes('spec-hunter')) failed++;
    // 清理，避免污染后续手动测试的 localStorage
    await evalJs(`localStorage.removeItem('tankbattle.customStrategies')`);
  }

  // 可选：轮询直到出现交火（UNTIL=hit）或击杀（UNTIL=kill），再截图；超时则照常继续
  const until = process.env.UNTIL;
  if (until) {
    const deadline = Date.now() + (Number(process.env.MAXWAIT) || 60000);
    while (Date.now() < deadline) {
      const s = await evalJs(`({
        hit: [...document.querySelectorAll('[data-f="hp"]')].some((e) => { const n = Number(e.textContent); return Number.isFinite(n) && n < 100; }) && document.getElementById('banner').classList.contains('hidden'),
        kill: document.querySelectorAll('#log li').length > 0,
        end: document.getElementById('banner').classList.contains('sticky'),
      })`).catch(() => null);
      if (s && s[until]) { console.log(`抓到 ${until}，等待 300ms 后截图`); await sleep(300); break; }
      await sleep(400);
    }
  }

  const status = await evalJs(`(() => {
    const $ = (id) => document.getElementById(id);
    return {
      gpu: $('gpu-info')?.textContent,
      fallback: !$('fallback').classList.contains('hidden') ? $('fallback').textContent.trim().slice(0, 200) : null,
      timer: $('timer')?.textContent,
      round: $('round-info')?.textContent,
      fps: $('fps')?.textContent,
      hp: [...document.querySelectorAll('[data-f="hp"]')].map((e) => e.textContent),
      kills: [...document.querySelectorAll('[data-f="kills"]')].map((e) => e.textContent),
      wins: [...document.querySelectorAll('[data-f="wins"]')].map((e) => e.textContent),
      labels: [...document.querySelectorAll('.label')].map((e) => e.style.display === 'none' ? null : e.textContent).filter(Boolean),
      labelTransform: document.querySelector('.label')?.style.transform,
      log: [...document.querySelectorAll('#log li')].slice(0, 6).map((e) => e.textContent.trim()),
      banner: $('banner').classList.contains('hidden') ? null : $('banner-title').textContent + ' / ' + $('banner-sub').textContent,
      bannerBtn: $('banner-btn').textContent,
      scorePreview: [...document.querySelectorAll('#score-table tbody .tm')].map((e) => e.textContent.trim()),
      notice: $('gpu-notice').classList.contains('hidden') ? null : $('gpu-notice-text').textContent,
      renderer: !$('gpu').classList.contains('hidden') ? 'webgpu' : (!$('c2d').classList.contains('hidden') ? 'canvas2d' : 'none'),
      options: [...document.querySelectorAll('#team-list select')][0] ? [...document.querySelectorAll('#team-list select')[0].options].map((o) => o.value) : [],
      selected: [...document.querySelectorAll('#team-list select')].map((s) => s.value),
      canvas: [$('gpu').width, $('gpu').height],
    };
  })()`);
  console.log(JSON.stringify(status, null, 2));
  if (!status || typeof status !== 'object') throw new Error('取不到页面状态：页面没有正常加载（再跑一次并看上面的 问题 列表，或手动打开 ' + url + ' 看控制台）');

  // 控制台与异常
  const problems = [];
  for (const e of events) {
    if (e.method === 'Runtime.exceptionThrown') problems.push('EXCEPTION: ' + (e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text));
    if (process.env.NOGPU && e.method === 'Runtime.consoleAPICalled' && e.params.type === 'warning') continue; // 无 GPU 模式下的预期告警
    if (e.method === 'Runtime.consoleAPICalled' && (e.params.type === 'error' || e.params.type === 'warning')) {
      problems.push(`CONSOLE.${e.params.type}: ` + e.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    }
    if (e.method === 'Log.entryAdded' && e.params.entry.level === 'error') problems.push('LOG: ' + e.params.entry.text);
  }
  const all = events.length;
  console.log(`事件总数 ${all}，问题 ${problems.length} 个`);
  for (const p of problems) { console.log('  ' + p); failed++; }
  if (process.env.NOGPU) {
    if (!status.gpu?.startsWith('WebGPU 不可用')) { console.log('  应提示 WebGPU 不可用'); failed++; }
    if (status.renderer !== 'canvas2d') { console.log('  应回退到 Canvas2D'); failed++; }
  } else if (!status.gpu?.startsWith('WebGPU 就绪')) { console.log('  GPU 未就绪'); failed++; }
  if (IDLE) {
    if (!status.banner?.startsWith('准备就绪')) { console.log('  准备阶段应显示「准备就绪」横幅，实际：' + status.banner); failed++; }
    if (status.bannerBtn !== '▶ 开始新一局') { console.log('  横幅按钮应为「▶ 开始新一局」，实际：' + status.bannerBtn); failed++; }
    if (status.timer !== '待开始' || status.round !== '未开始') { console.log(`  准备阶段计时器/回合信息应为 待开始/未开始，实际：${status.timer}/${status.round}`); failed++; }
    if (status.labels.length) { console.log('  准备阶段不应有坦克标签'); failed++; }
    if (!status.scorePreview?.length || status.scorePreview.some((x) => !x)) { console.log('  记分板应预览全部阵容：' + JSON.stringify(status.scorePreview)); failed++; }
  } else {
    if (status.banner?.startsWith('准备就绪')) { console.log('  autostart 模式不应停在准备阶段'); failed++; }
  }

  if (process.env.DLG) { // 打开策略对话框再截图
    await evalJs(`document.getElementById('btn-strategies').click()`);
    await sleep(600);
  }
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  mkdirSync(dirname(outPng), { recursive: true });
  writeFileSync(outPng, Buffer.from(shot.result.data, 'base64'));
  console.log('截图已保存: ' + outPng);
  ws.close();
} catch (e) {
  console.log('检查失败:', e.message);
  console.log(stderr.split('\n').filter((l) => /webgpu|gpu|error/i.test(l)).slice(0, 15).join('\n'));
  failed++;
} finally {
  chrome.kill('SIGKILL');
}
process.exit(failed ? 1 : 0);
