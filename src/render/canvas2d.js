// Canvas2D 后备渲染器：与 WebGPU 渲染器接口相同（resize / computeView / render）。
// 页面一开始就用它启动游戏；WebGPU 就绪后由 main.js 切换。着色效果按 WGSL 版本的 SDF 规则用 Canvas 路径复刻。
import { DrawList, paintWorld, SHAPE } from './drawlist.js';
import { syncSize, computeView } from './view.js';

const MAX_INSTANCES = 16000;
const rgba = (r, g, b, a) => `rgba(${(r * 255) | 0},${(g * 255) | 0},${(b * 255) | 0},${a.toFixed(3)})`;

export class Canvas2DRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.name = 'Canvas2D';
    this.width = 0; this.height = 0; this.dpr = 1;
    this.dl = new DrawList(MAX_INSTANCES);
    this.floorKey = '';
    this.floor = document.createElement('canvas');
    this.glows = new Map();
    this.resize();
  }

  resize() { return syncSize(this.canvas, this); }
  computeView(worldW, worldH, insetCss) { this.resize(); return computeView(this, worldW, worldH, insetCss); }

  _glowSprite(r, g, b) {
    const key = `${(r * 31) | 0},${(g * 31) | 0},${(b * 31) | 0}`;
    let c = this.glows.get(key);
    if (c) return c;
    c = document.createElement('canvas');
    c.width = c.height = 128;
    const g2 = c.getContext('2d');
    const grad = g2.createRadialGradient(64, 64, 0, 64, 64, 64);
    const rr = (key.split(',')[0] / 31), gg = (key.split(',')[1] / 31), bb = (key.split(',')[2] / 31);
    grad.addColorStop(0, rgba(rr, gg, bb, 1));
    grad.addColorStop(0.35, rgba(rr, gg, bb, 0.69));
    grad.addColorStop(0.6, rgba(rr, gg, bb, 0.34));
    grad.addColorStop(0.85, rgba(rr, gg, bb, 0.11));
    grad.addColorStop(1, rgba(rr, gg, bb, 0));
    g2.fillStyle = grad;
    g2.fillRect(0, 0, 128, 128);
    this.glows.set(key, c);
    return c;
  }

  // 地面：按视图参数缓存到离屏画布
  _floorCanvas(worldW, worldH, view) {
    const key = `${worldW}x${worldH}|${view.scale.toFixed(4)}|${view.ox.toFixed(1)},${view.oy.toFixed(1)}|${this.width}x${this.height}`;
    if (key === this.floorKey) return this.floor;
    this.floorKey = key;
    const c = this.floor;
    c.width = this.width; c.height = this.height;
    const g = c.getContext('2d');
    const { scale: s, ox, oy } = view;
    const px = 1 / s;
    g.fillStyle = '#05070b';
    g.fillRect(0, 0, c.width, c.height);
    g.save();
    g.beginPath();
    g.rect(ox, oy, worldW * s, worldH * s);
    g.clip();
    // 棋盘格
    for (let y = 0; y < worldH; y++) {
      for (let x = 0; x < worldW; x++) {
        g.fillStyle = (x + y) % 2 ? 'rgb(23,26,32)' : 'rgb(19,22,27)';
        g.fillRect(ox + x * s, oy + y * s, s + 0.5, s + 0.5);
      }
    }
    // 网格线
    g.strokeStyle = 'rgba(61,70,88,0.55)';
    g.lineWidth = Math.max(1, px * 0.7);
    g.beginPath();
    for (let x = 0; x <= worldW; x++) { g.moveTo(ox + x * s, oy); g.lineTo(ox + x * s, oy + worldH * s); }
    for (let y = 0; y <= worldH; y++) { g.moveTo(ox, oy + y * s); g.lineTo(ox + worldW * s, oy + y * s); }
    g.stroke();
    // 主网格
    g.strokeStyle = 'rgba(90,102,128,0.6)';
    g.lineWidth = Math.max(1.2, px * 1.1);
    g.beginPath();
    for (let x = 0; x <= worldW; x += 8) { g.moveTo(ox + x * s, oy); g.lineTo(ox + x * s, oy + worldH * s); }
    for (let y = 0; y <= worldH; y += 8) { g.moveTo(ox, oy + y * s); g.lineTo(ox + worldW * s, oy + y * s); }
    g.stroke();
    // 暗角
    const vg = g.createRadialGradient(ox + worldW * s / 2, oy + worldH * s / 2, Math.min(worldW, worldH) * s * 0.3, ox + worldW * s / 2, oy + worldH * s / 2, Math.max(worldW, worldH) * s * 0.72);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(0,0,0,0.5)');
    g.fillStyle = vg;
    g.fillRect(ox, oy, worldW * s, worldH * s);
    g.restore();
    return c;
  }

  render(world, view, opts = {}) {
    if (this.width === 0 || this.height === 0) return;
    const ctx = this.ctx;
    const s = view.scale, px = 1 / s;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.drawImage(this._floorCanvas(world.w, world.h, view), 0, 0);
    // 锁圈：圈外红色调 + 边界亮红环（与 WGSL 地面着色器一致）
    const z = world.zone;
    if (z && z.active) {
      const zx = z.x * s + view.ox, zy = z.y * s + view.oy, zr = z.r * s;
      ctx.fillStyle = 'rgba(255, 40, 40, 0.14)';
      ctx.beginPath(); ctx.rect(0, 0, this.width, this.height); ctx.arc(zx, zy, zr, 0, Math.PI * 2, true); ctx.fill('evenodd');
      ctx.strokeStyle = 'rgba(255, 80, 70, 0.9)'; ctx.lineWidth = Math.max(2, 0.2 * s);
      ctx.beginPath(); ctx.arc(zx, zy, zr, 0, Math.PI * 2); ctx.stroke();
      if (z.nextT !== null && (z.ramping || z.nextT - world.battleTime <= 5)) {   // 下一步的圈：淡色细环预告
        ctx.strokeStyle = 'rgba(255, 150, 130, 0.45)'; ctx.lineWidth = Math.max(1, 0.08 * s);
        ctx.beginPath(); ctx.arc(zx, zy, z.nextR * s, 0, Math.PI * 2); ctx.stroke();
      }
    }

    const dl = this.dl;
    dl.reset();
    paintWorld(dl, world, opts);
    const d = dl.data;
    for (let i = 0; i < dl.count; i++) {
      const o = i * 12;
      const a = d[o + 3];
      if (a <= 0.003) continue;
      const r = d[o], g = d[o + 1], b = d[o + 2];
      const x = d[o + 4] * s + view.ox, y = d[o + 5] * s + view.oy;
      const w = d[o + 6] * s, h = d[o + 7] * s;
      const rot = d[o + 8], shape = d[o + 9] | 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.translate(x, y);
      if (rot) ctx.rotate(rot);
      const hw = w / 2, hh = h / 2, rmin = Math.min(hw, hh);
      switch (shape) {
        case SHAPE.GLOW: {
          ctx.globalAlpha = a;
          const sprite = this._glowSprite(r, g, b);
          ctx.drawImage(sprite, -hw, -hh, w, h);
          ctx.globalAlpha = 1;
          break;
        }
        case SHAPE.CIRCLE:
          ctx.fillStyle = rgba(r, g, b, a);
          ctx.beginPath(); ctx.arc(0, 0, rmin, 0, Math.PI * 2); ctx.fill();
          break;
        case SHAPE.RING: {
          const t = Math.min(Math.max(rmin * 0.12, px * 1.2), 0.08 * s);
          ctx.strokeStyle = rgba(r, g, b, a);
          ctx.lineWidth = t * 2;
          ctx.beginPath(); ctx.arc(0, 0, Math.max(0.1, rmin - t), 0, Math.PI * 2); ctx.stroke();
          break;
        }
        case SHAPE.DIAMOND:
          ctx.fillStyle = rgba(r, g, b, a);
          ctx.beginPath(); ctx.moveTo(hw, 0); ctx.lineTo(0, hh); ctx.lineTo(-hw, 0); ctx.lineTo(0, -hh); ctx.closePath(); ctx.fill();
          break;
        case SHAPE.TRIANGLE:
          ctx.fillStyle = rgba(r, g, b, a);
          ctx.beginPath(); ctx.moveTo(hw, 0); ctx.lineTo(-hw, hh); ctx.lineTo(-hw, -hh); ctx.closePath(); ctx.fill();
          break;
        case SHAPE.RECT_OUTLINE: {
          const t = Math.min(Math.max(rmin * 0.15, px * 1.2), 0.08 * s);
          ctx.strokeStyle = rgba(r, g, b, a);
          ctx.lineWidth = t * 2;
          ctx.strokeRect(-hw + t, -hh + t, w - t * 2, h - t * 2);
          break;
        }
        default: {
          const rr = rmin * 0.56;
          ctx.fillStyle = rgba(r, g, b, a);
          ctx.beginPath();
          if (ctx.roundRect) ctx.roundRect(-hw, -hh, w, h, rr); else ctx.rect(-hw, -hh, w, h);
          ctx.fill();
        }
      }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }
}
