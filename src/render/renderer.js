// WebGPU 渲染器：两条管线（程序化地面 + 实例化 SDF 图元），每帧 2 个 draw call。
// 初始化带阶段状态回调与超时，便于页面在 GPU 不可用时给出明确提示并退回 Canvas2D。
import { WGSL } from './shaders.js';
import { DrawList, paintWorld } from './drawlist.js';
import { syncSize, computeView } from './view.js';

const MAX_INSTANCES = 16000;
const UNIFORM_FLOATS = 20; // 10 个有效 float + 锁圈 vec4（偏移 48）+ 预告环 vec4（偏移 64），各按 16 字节对齐

function withTimeout(promise, ms, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${message}（超过 ${Math.round(ms / 1000)} 秒）`)), ms);
    promise.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
}

export class Renderer {
  /**
   * 创建渲染器。
   * @param {HTMLCanvasElement} canvas
   * @param {(status:string)=>void} [onStatus] 阶段提示
   */
  static async create(canvas, onStatus = () => {}) {
    if (!navigator.gpu) {
      throw new Error('当前浏览器不支持 WebGPU。请使用 Chrome / Edge 113+、Safari 18+ 或 Firefox 141+。');
    }
    onStatus('正在请求 GPU 适配器…');
    let adapter = null;
    try {
      adapter = await withTimeout(navigator.gpu.requestAdapter(), 15000, '请求 GPU 适配器超时');
    } catch (e) {
      throw new Error(`请求 GPU 适配器失败：${e.message || e}`);
    }
    if (!adapter) {
      // 有些平台需要显式请求低功耗/软件适配器
      adapter = await withTimeout(navigator.gpu.requestAdapter({ forceFallbackAdapter: true }), 10000, '请求 GPU 适配器超时').catch(() => null);
    }
    if (!adapter) throw new Error('未找到可用的 WebGPU 适配器（GPU）。可能被浏览器禁用，请检查硬件加速设置。');
    let info = {};
    try { info = adapter.info || (adapter.requestAdapterInfo ? await adapter.requestAdapterInfo() : {}); } catch { /* ignore */ }

    onStatus('正在创建 GPU 设备…');
    const device = await withTimeout(adapter.requestDevice(), 15000, '创建 GPU 设备超时');
    const context = canvas.getContext('webgpu');
    if (!context) throw new Error('无法创建 WebGPU 画布上下文。');
    const format = navigator.gpu.getPreferredCanvasFormat();

    onStatus('正在编译着色器…');
    const r = new Renderer(canvas, device, context, format, info);
    await withTimeout(r.ready, 30000, '着色器编译超时');
    onStatus('WebGPU 就绪');
    return r;
  }

  constructor(canvas, device, context, format, info) {
    this.name = 'WebGPU';
    this.canvas = canvas;
    this.device = device;
    this.context = context;
    this.format = format;
    this.info = info;
    this.width = 0;
    this.height = 0;
    this.dpr = 1;

    const module = device.createShaderModule({ code: WGSL });
    this.shaderMessages = [];
    module.getCompilationInfo?.().then((ci) => {
      for (const m of ci.messages) {
        this.shaderMessages.push(`[${m.type}] 第 ${m.lineNum} 行: ${m.message}`);
        if (m.type === 'error') console.error('[WGSL]', m.message, `第 ${m.lineNum} 行`);
        else console.warn('[WGSL]', m.message, `第 ${m.lineNum} 行`);
      }
    }).catch(() => {});

    const layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
      ],
    });
    this.layout = layout;
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const blend = {
      color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    };
    const targets = [{ format, blend }];
    // 异步创建管线：不阻塞主线程，也能把编译错误变成可捕获的 rejection
    this.ready = Promise.all([
      device.createRenderPipelineAsync({
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vsFloor' },
        fragment: { module, entryPoint: 'fsFloor', targets: [{ format }] },
        primitive: { topology: 'triangle-list' },
      }),
      device.createRenderPipelineAsync({
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vsMain' },
        fragment: { module, entryPoint: 'fsMain', targets },
        primitive: { topology: 'triangle-list' },
      }),
    ]).then(([floorPipe, instPipe]) => { this.floorPipe = floorPipe; this.instPipe = instPipe; });

    this.uniformBuf = device.createBuffer({ size: UNIFORM_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.instanceBuf = device.createBuffer({ size: MAX_INSTANCES * 48, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.bindGroup = device.createBindGroup({
      layout,
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuf } },
        { binding: 1, resource: { buffer: this.instanceBuf } },
      ],
    });
    this.uniformData = new Float32Array(UNIFORM_FLOATS);
    this.dl = new DrawList(MAX_INSTANCES);
    this.resize();
  }

  resize() {
    if (syncSize(this.canvas, this)) {
      this.context.configure({ device: this.device, format: this.format, alphaMode: 'opaque' });
    }
  }

  computeView(worldW, worldH, insetCss) { this.resize(); return computeView(this, worldW, worldH, insetCss); }

  render(world, view, opts = {}) {
    if (this.width === 0 || this.height === 0 || !this.instPipe) return;
    const dl = this.dl;
    dl.reset();
    paintWorld(dl, world, opts);

    const u = this.uniformData;
    u[0] = world.w; u[1] = world.h;
    u[2] = view.scale; u[3] = 1 / view.scale;
    u[4] = view.ox; u[5] = view.oy;
    u[6] = this.width; u[7] = this.height;
    u[8] = opts.time || 0; u[9] = 0; u[10] = 0; u[11] = 0;
    const z = world.zone;
    u[12] = z ? z.x : 0; u[13] = z ? z.y : 0; u[14] = z ? z.r : 0; u[15] = z && z.active ? 1 : 0;
    const showNext = !!(z && z.active && z.nextT !== null && (z.ramping || z.nextT - world.battleTime <= 5));
    u[16] = z ? z.nextR : 0; u[17] = showNext ? 1 : 0; u[18] = 0; u[19] = 0;
    this.device.queue.writeBuffer(this.uniformBuf, 0, u);
    if (dl.count > 0) this.device.queue.writeBuffer(this.instanceBuf, 0, dl.data, 0, dl.count * 12);

    const enc = this.device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [{
        view: this.context.getCurrentTexture().createView(),
        clearValue: { r: 0.02, g: 0.024, b: 0.036, a: 1 },
        loadOp: 'clear',
        storeOp: 'store',
      }],
    });
    pass.setBindGroup(0, this.bindGroup);
    pass.setPipeline(this.floorPipe);
    pass.draw(3);
    if (dl.count > 0) {
      pass.setPipeline(this.instPipe);
      pass.draw(6, dl.count);
    }
    pass.end();
    this.device.queue.submit([enc.finish()]);
  }
}
