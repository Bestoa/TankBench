// WGSL 着色器源码。两个管线共用一组绑定：uniform + 实例存储缓冲。
// 世界坐标：原点在竞技场左上角，x 向右，y 向下，单位 = 格。

export const WGSL = /* wgsl */ `
struct Uniforms {
  worldSize : vec2f,   // 竞技场尺寸（格）
  scale     : f32,     // 每格对应的像素数
  pxWorld   : f32,     // 每像素对应的格数（1/scale），用于抗锯齿
  offset    : vec2f,   // 世界原点 (0,0) 在画布上的像素位置
  viewport  : vec2f,   // 画布像素尺寸
  time      : f32,
  flags     : f32,
  zone      : vec4f,    // 锁圈：圆心 x, y，当前半径（格），是否启用（0/1）；按 16 字节对齐放在末尾
  zone2     : vec4f,    // 下一步半径（格），是否显示预告环（0/1），预留，预留
};

struct Instance {
  color    : vec4f,   // rgba（非预乘，输出时预乘）
  posSize  : vec4f,   // 中心 x, y, 宽, 高（世界单位）
  rotShape : vec4f,   // 旋转(弧度), 形状 id, 0, 0
};

@group(0) @binding(0) var<uniform> U : Uniforms;
@group(0) @binding(1) var<storage, read> instances : array<Instance>;

fn toClip(p : vec2f) -> vec2f {
  let px = p * U.scale + U.offset;
  let ndc = px / U.viewport * 2.0 - vec2f(1.0);
  return vec2f(ndc.x, -ndc.y);
}

// ---------------------------------------------------------------- 地面
@vertex fn vsFloor(@builtin(vertex_index) vi : u32) -> @builtin(position) vec4f {
  var pos = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(pos[vi], 0.0, 1.0);
}

fn hash21(p : vec2f) -> f32 {
  return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453);
}

@fragment fn fsFloor(@builtin(position) fc : vec4f) -> @location(0) vec4f {
  let px = fc.xy;
  let world = (px - U.offset) / U.scale;
  var col = vec3f(0.02, 0.024, 0.036);
  let inside = world.x >= 0.0 && world.y >= 0.0 && world.x <= U.worldSize.x && world.y <= U.worldSize.y;
  if (inside) {
    let cell = floor(world);
    let checker = f32((i32(cell.x) + i32(cell.y)) % 2);
    col = mix(vec3f(0.075, 0.085, 0.105), vec3f(0.09, 0.10, 0.125), checker);
    let lw = U.pxWorld * 0.6;
    let gx = 0.5 - abs(fract(world.x) - 0.5);
    let gy = 0.5 - abs(fract(world.y) - 0.5);
    let g = min(gx, gy);
    let line = 1.0 - smoothstep(0.0, lw, g);
    col = mix(col, vec3f(0.16, 0.18, 0.23), line * 0.5);
    let mx = abs(world.x - 8.0 * round(world.x / 8.0));
    let my = abs(world.y - 8.0 * round(world.y / 8.0));
    let major = 1.0 - smoothstep(0.0, lw * 1.6, min(mx, my));
    col = mix(col, vec3f(0.2, 0.23, 0.3), major * 0.6);
    let c = world / U.worldSize - vec2f(0.5);
    col *= 1.0 - dot(c, c);
    // 锁圈：圈外红色调，边界亮红环
    if (U.zone.w > 0.5) {
      let dz = distance(world, U.zone.xy);
      if (dz > U.zone.z) { col = mix(col, vec3f(0.42, 0.06, 0.06), 0.42); }
      let ring = 1.0 - smoothstep(0.0, U.pxWorld * 2.5, abs(dz - U.zone.z) - 0.1);
      col = mix(col, vec3f(1.0, 0.3, 0.25), ring * 0.9);
      if (U.zone2.y > 0.5) {   // 下一步的圈：淡色细环预告
        let dz2 = distance(world, U.zone.xy);
        let ring2 = 1.0 - smoothstep(0.0, U.pxWorld * 1.5, abs(dz2 - U.zone2.x) - 0.04);
        col = mix(col, vec3f(1.0, 0.6, 0.5), ring2 * 0.45);
      }
    }
    col += (hash21(px) - 0.5) * 0.01;
  }
  return vec4f(col, 1.0);
}

// ---------------------------------------------------------------- 实例
struct VSOut {
  @builtin(position) position : vec4f,
  @location(0) p : vec2f,       // 图元自身坐标系里的局部坐标（未旋转，世界单位），中心为原点；供片元 SDF 使用
  @location(1) shape : f32,
  @location(2) color : vec4f,
  @location(3) size : vec2f,
};

const QUAD : array<vec2f, 6> = array<vec2f, 6>(
  vec2f(-0.5, -0.5), vec2f(0.5, -0.5), vec2f(0.5, 0.5),
  vec2f(-0.5, -0.5), vec2f(0.5, 0.5), vec2f(-0.5, 0.5));

@vertex fn vsMain(@builtin(vertex_index) vi : u32, @builtin(instance_index) ii : u32) -> VSOut {
  let inst = instances[ii];
  var quad = QUAD;
  let l = quad[vi];
  let c = cos(inst.rotShape.x);
  let s = sin(inst.rotShape.x);
  // 先缩放成 w×h 的矩形（图元局部坐标），再整体旋转。
  // 顺序不能反：若先旋转单位方块再按屏幕 x/y 缩放，细长矩形（履带、炮管、连线）在斜向会被压成扁平的"翅膀"。
  let local = l * inst.posSize.zw;
  let r = vec2f(local.x * c - local.y * s, local.x * s + local.y * c);
  return VSOut(vec4f(toClip(inst.posSize.xy + r), 0.0, 1.0), local, inst.rotShape.y, inst.color, inst.posSize.zw);
}

fn sdBox(p : vec2f, b : vec2f) -> f32 {
  let d = abs(p) - b;
  return length(max(d, vec2f(0.0))) + min(max(d.x, d.y), 0.0);
}

// iq 的三角形 SDF
fn sdTriangle(p : vec2f, p0 : vec2f, p1 : vec2f, p2 : vec2f) -> f32 {
  let e0 = p1 - p0; let e1 = p2 - p1; let e2 = p0 - p2;
  let v0 = p - p0; let v1 = p - p1; let v2 = p - p2;
  let pq0 = v0 - e0 * clamp(dot(v0, e0) / dot(e0, e0), 0.0, 1.0);
  let pq1 = v1 - e1 * clamp(dot(v1, e1) / dot(e1, e1), 0.0, 1.0);
  let pq2 = v2 - e2 * clamp(dot(v2, e2) / dot(e2, e2), 0.0, 1.0);
  let s = sign(e0.x * e2.y - e0.y * e2.x);
  let d = min(min(vec2f(dot(pq0, pq0), s * (v0.x * e0.y - v0.y * e0.x)),
                  vec2f(dot(pq1, pq1), s * (v1.x * e1.y - v1.y * e1.x))),
                  vec2f(dot(pq2, pq2), s * (v2.x * e2.y - v2.y * e2.x)));
  return -sqrt(d.x) * sign(d.y);
}

fn coverage(d : f32) -> f32 {
  return 1.0 - smoothstep(-U.pxWorld, U.pxWorld, d);
}

@fragment fn fsMain(in : VSOut) -> @location(0) vec4f {
  let p = in.p;
  let hf = 0.5 * in.size;
  let rmin = min(hf.x, hf.y);
  let shape = i32(in.shape + 0.5);
  var a : f32 = 0.0;
  if (shape == 6) {
    // 柔和辉光：高斯衰减
    let r = length(p) / max(rmin, 1e-4);
    a = exp(-r * r * 3.0) * (1.0 - smoothstep(0.85, 1.0, r));
  } else {
    var d : f32 = 1e9;
    if (shape == 1) {
      d = length(p) - rmin;
    } else if (shape == 2) {
      let t = clamp(rmin * 0.12, U.pxWorld * 1.2, 0.08);
      d = abs(length(p) - (rmin - t)) - t;
    } else if (shape == 3) {
      d = (abs(p.x) * hf.y + abs(p.y) * hf.x - hf.x * hf.y) / length(vec2f(hf.y, hf.x));
    } else if (shape == 4) {
      d = sdTriangle(p, vec2f(hf.x, 0.0), vec2f(-hf.x, hf.y), vec2f(-hf.x, -hf.y));
    } else if (shape == 5) {
      let t = clamp(rmin * 0.15, U.pxWorld * 1.2, 0.08);
      d = abs(sdBox(p, hf - vec2f(t))) - t;
    } else {
      let rr = rmin * 0.28;
      d = sdBox(p, hf - vec2f(rr)) - rr;
    }
    a = coverage(d);
  }
  let alpha = clamp(in.color.a * a, 0.0, 1.0);
  return vec4f(in.color.rgb * alpha, alpha);
}
`;
