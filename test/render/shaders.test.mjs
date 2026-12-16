// src/render/shaders.js：WGSL 源码的结构性契约——入口点、uniform / 实例布局与 renderer.js 的写入偏移一致、
// 顶点输出与片元输入对应、形状 id 与 drawlist.js 的 SHAPE 一致、预乘 alpha 混合。不依赖 GPU，只做文本层面的解析。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { WGSL } from '../../src/render/shaders.js';
import { SHAPE, STRIDE } from '../../src/render/drawlist.js';

const SHADER_FILE = readFileSync(new URL('../../src/render/shaders.js', import.meta.url), 'utf8');
const RENDERER = readFileSync(new URL('../../src/render/renderer.js', import.meta.url), 'utf8');
const CANVAS2D = readFileSync(new URL('../../src/render/canvas2d.js', import.meta.url), 'utf8');

/** 解析 `struct Name { a : type, b : type, // 注释 }` 的成员列表 */
function structMembers(name) {
  const m = WGSL.match(new RegExp(`struct ${name}\\s*\\{([\\s\\S]*?)\\}`));
  assert.ok(m, `WGSL 里应有 struct ${name}`);
  return m[1].split('\n').map((l) => l.replace(/\/\/.*$/, '').trim()).filter(Boolean).map((l, i) => {
    const mm = l.match(/^(\w+)\s*:\s*(\w+)\s*,?$/);      // 成员以逗号结尾
    assert.ok(mm, `struct ${name} 第 ${i + 1} 个成员无法解析：${l}`);
    return { name: mm[1], type: mm[2] };
  });
}
/** WGSL uniform 地址空间的对齐规则：f32 4/4、vec2f 8/8、vec4f 16/16；结构体总长按 16 对齐 */
function layout(members) {
  const S = { f32: 4, vec2f: 8, vec4f: 16 };
  let cur = 0;
  const offsets = {};
  for (const m of members) { assert.ok(S[m.type], `未知类型 ${m.type}`); cur = Math.ceil(cur / S[m.type]) * S[m.type]; offsets[m.name] = cur; cur += S[m.type]; }
  return { offsets, size: Math.ceil(cur / 16) * 16 };
}
const fnDecl = (stage, name) => new RegExp(`@${stage}\\s+fn\\s+${name}\\s*\\(`).test(WGSL);

test('WGSL：非空字符串，文件零 import，着色器里没有 ES module 语法', () => {
  assert.equal(typeof WGSL, 'string');
  assert.ok(WGSL.length > 1000);
  assert.ok(!/^\s*import\s/m.test(SHADER_FILE), 'shaders.js 不应 import 任何东西');
  assert.ok(!/\bimport\b/.test(WGSL));
});

test('WGSL 入口点：renderer.js 里四个 entryPoint 都存在，且 stage 匹配（vs* 为 @vertex、fs* 为 @fragment）', () => {
  const used = [...RENDERER.matchAll(/entryPoint:\s*'(\w+)'/g)].map((m) => m[1]);
  assert.deepEqual(used, ['vsFloor', 'fsFloor', 'vsMain', 'fsMain']);
  for (const name of used) assert.ok(fnDecl(name.startsWith('vs') ? 'vertex' : 'fragment', name), `缺少入口 ${name}`);
  // 顶点/片元配对：地面管线 vsFloor+fsFloor（不混合），实例管线 vsMain+fsMain（预乘混合）
  assert.ok(/entryPoint: 'fsFloor', targets: \[\{ format \}\]/.test(RENDERER), '地面管线：不混合（直接覆盖）');
  assert.ok(/entryPoint: 'fsMain', targets \}/.test(RENDERER) && /const targets = \[\{ format, blend \}\]/.test(RENDERER), '实例管线：带预乘混合');
  const declared = [...WGSL.matchAll(/@(vertex|fragment)\s+fn\s+(\w+)/g)].map((m) => `${m[1]}:${m[2]}`).sort();
  assert.deepEqual(declared, ['fragment:fsFloor', 'fragment:fsMain', 'vertex:vsFloor', 'vertex:vsMain'], '着色器里没有多余的入口');
});

test('Uniforms 布局：锁圈 zone 在字节偏移 48（float[12]）、预告环 zone2 在 64（float[16]），总长 = UNIFORM_FLOATS×4 = 80', () => {
  const uniforms = layout(structMembers('Uniforms'));
  assert.deepEqual(Object.keys(uniforms.offsets), ['worldSize', 'scale', 'pxWorld', 'offset', 'viewport', 'time', 'flags', 'zone', 'zone2']);
  const floats = Number(RENDERER.match(/const UNIFORM_FLOATS = (\d+)/)?.[1]);
  assert.equal(floats, 20, 'renderer.js 的 UNIFORM_FLOATS');
  assert.equal(uniforms.offsets.zone, 48);
  assert.equal(uniforms.offsets.zone2, 64);
  assert.equal(uniforms.size, floats * 4, '结构体总长应等于 uniform 缓冲区大小');
  assert.equal(uniforms.offsets.zone2 + 16, uniforms.size, 'zone2 之后没有别的成员');
  // 缓冲区确实按 UNIFORM_FLOATS*4 分配，并整块写入
  assert.ok(RENDERER.includes(`size: UNIFORM_FLOATS * 4`));
  assert.ok(/writeBuffer\(this\.uniformBuf, 0, u\)/.test(RENDERER));
});

test('Uniforms 写入：renderer.js 写 u[12..15] = 锁圈 (x, y, r, 启用)，u[16..19] = 预告环 (nextR, 显示, 0, 0)，与着色器的字段用法一一对应', () => {
  const w = (i) => { const m = RENDERER.match(new RegExp(`u\\[${i}\\] = ([^;]+);`)); assert.ok(m, `renderer.js 应写 u[${i}]`); return m[1]; };
  assert.equal(w(12), 'z ? z.x : 0');
  assert.equal(w(13), 'z ? z.y : 0');
  assert.equal(w(14), 'z ? z.r : 0');
  assert.equal(w(15), 'z && z.active ? 1 : 0');
  assert.equal(w(16), 'z ? z.nextR : 0');
  assert.equal(w(17), 'showNext ? 1 : 0');
  assert.equal(w(18), '0'); assert.equal(w(19), '0');
  for (let i = 0; i <= 11; i++) assert.ok(RENDERER.match(new RegExp(`u\\[${i}\\] = `)), `u[${i}] 也有写入`);
  assert.ok(!RENDERER.match(/u\[(\d+)\] = /)[0].includes('u[20]') && !/u\[2[0-9]\] =/.test(RENDERER), '没有越过 20 个 float 的写入');
  // 着色器：zone.xy 圆心、zone.z 当前半径、zone.w 启用开关；zone2.x 下一步半径、zone2.y 预告开关
  assert.ok(WGSL.includes('if (U.zone.w > 0.5)'), '锁圈只在 zone.w 置位时绘制');
  assert.ok(WGSL.includes('distance(world, U.zone.xy)'));
  assert.ok(WGSL.includes('abs(dz - U.zone.z)'), '当前圈半径来自 zone.z');
  assert.ok(WGSL.includes('if (U.zone2.y > 0.5)'), '预告环受 zone2.y 控制');
  assert.ok(WGSL.includes('abs(dz2 - U.zone2.x)'), '预告环半径来自 zone2.x');
  // 10 个基础字段：worldSize/scale/pxWorld/offset/viewport/time 的偏移 0/8/12/16/24/32 与 u[0..8] 对应
  const u = layout(structMembers('Uniforms')).offsets;
  assert.deepEqual([u.worldSize, u.scale, u.pxWorld, u.offset, u.viewport, u.time, u.flags].map((b) => b / 4), [0, 2, 3, 4, 6, 8, 9]);
  assert.equal(w(0), 'world.w'); assert.equal(w(1), 'world.h'); assert.equal(w(2), 'view.scale'); assert.equal(w(3), '1 / view.scale');
  assert.equal(w(4), 'view.ox'); assert.equal(w(5), 'view.oy'); assert.equal(w(6), 'this.width'); assert.equal(w(7), 'this.height'); assert.equal(w(8), 'opts.time || 0');
});

test('Instance 布局：三个 vec4f = 48 字节 = STRIDE×4，与两个渲染器的缓冲区 / 步长一致', () => {
  const inst = structMembers('Instance');
  assert.deepEqual(inst, [{ name: 'color', type: 'vec4f' }, { name: 'posSize', type: 'vec4f' }, { name: 'rotShape', type: 'vec4f' }]);
  assert.equal(layout(inst).size, 48);
  assert.equal(STRIDE * 4, 48);
  assert.ok(RENDERER.includes('MAX_INSTANCES * 48'), '实例缓冲区按 48 字节/实例分配');
  assert.ok(RENDERER.includes('dl.count * 12'), '上传 dl.count×12 个 float');
  assert.ok(CANVAS2D.includes('i * 12'), 'Canvas2D 后备渲染器按 12 个 float 解码');
  // 字段语义：posSize = xywh，rotShape = (旋转, 形状, 0, 0)，与 DrawList.push 的写入顺序一致
  assert.ok(WGSL.includes('inst.posSize.xy + r'), 'posSize.xy 是中心');
  assert.ok(WGSL.includes('local = l * inst.posSize.zw'), 'posSize.zw 是宽高');
  assert.ok(WGSL.includes('cos(inst.rotShape.x)'), 'rotShape.x 是旋转');
  assert.ok(WGSL.includes('inst.rotShape.y, inst.color, inst.posSize.zw'), 'rotShape.y 是形状 id');
});

test('顶点输出 / 片元输入：VSOut 的 @location 0..3 唯一，fsMain 以 VSOut 为输入；片元都输出 @location(0) vec4f', () => {
  const out = WGSL.match(/struct VSOut\s*\{([\s\S]*?)\}/);
  assert.ok(out, '应有 struct VSOut');
  const locs = [...out[1].matchAll(/@location\((\d+)\)/g)].map((m) => Number(m[1]));
  assert.deepEqual(locs, [0, 1, 2, 3]);
  assert.ok(/@builtin\(position\)\s+position\s*:\s*vec4f/.test(out[1]), 'position 是 builtin');
  assert.ok(/@fragment fn fsMain\(in : VSOut\)/.test(WGSL), '片元输入就是 VSOut');
  for (const m of WGSL.matchAll(/@fragment fn \w+\([^)]*\)\s*:\s*([^\n{]+)/g)) assert.equal(m[1].trim(), '@location(0) vec4f', '片元只有一个输出');
  // VSOut 之外不应有别的 @location（都是 VSOut → FS 的传递）
  const allLocs = [...WGSL.matchAll(/@location\((\d+)\)/g)].length;
  assert.equal(allLocs, 6, 'VSOut 4 个 + 两个片元各 1 个输出');
  assert.equal((RENDERER.match(/const targets = \[\{ format, blend \}\]/g) || []).length, 1, '实例管线只有一个颜色目标');
});

test('形状 id：着色器分支 1..6 与 SHAPE 常量一致，其余（RECT = 0）走默认的圆角矩形', () => {
  for (const [name, id] of Object.entries(SHAPE)) {
    if (name === 'RECT') continue;
    assert.ok(WGSL.includes(`shape == ${id}`), `着色器应有 shape == ${id}（${name}）的分支`);
  }
  assert.ok(!/shape == 0/.test(WGSL), '0 走 else 分支');
  assert.ok(/if \(shape == 6\) \{[\s\S]*?exp\(/.test(WGSL), '6 = 柔和辉光（高斯衰减）');
  assert.ok(/else \{\s*let rr = rmin \* 0\.28;\s*d = sdBox\(p, hf - vec2f\(rr\)\) - rr;/.test(WGSL), '默认分支 = 圆角矩形 SDF');
  assert.ok(WGSL.includes('let shape = i32(in.shape + 0.5);'), '形状 id 四舍五入成整数');
});

test('实例旋转：先按 posSize.zw 缩放再旋转（锁住"履带外叉"那次修复）', () => {
  const scale = WGSL.indexOf('let local = l * inst.posSize.zw;');
  const rotate = WGSL.indexOf('local.x * c - local.y * s');
  assert.ok(scale > 0 && rotate > scale, '缩放必须在旋转之前');
  assert.ok(!/QUAD[\s\S]*rotate\(/.test(WGSL), '不应先旋转单位方块');
});

test('预乘 alpha：片元输出 rgb×alpha，渲染器用 one / one-minus-src-alpha 混合', () => {
  assert.ok(WGSL.includes('return vec4f(in.color.rgb * alpha, alpha);'));
  assert.ok(RENDERER.includes("color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' }"));
  assert.ok(RENDERER.includes("alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' }"));
  assert.ok(WGSL.includes('let alpha = clamp(in.color.a * a, 0.0, 1.0);'), 'alpha 先钳到 [0,1]');
});

test('地面：全屏三角形 3 个顶点、不读取实例；坐标换算 y 轴翻转', () => {
  assert.ok(/pass\.draw\(3\)/.test(RENDERER), '地面画 3 个顶点');
  assert.ok(/pass\.draw\(6, dl\.count\)/.test(RENDERER), '实例：每实例 6 个顶点');
  assert.ok(WGSL.includes('array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0))'), '全屏大三角形');
  assert.ok(WGSL.includes('return vec2f(ndc.x, -ndc.y);'), '世界 y 向下 → 裁剪空间 y 取反');
  assert.ok(!/fn vsFloor[^]*?instances\[/.test(WGSL.slice(WGSL.indexOf('fn vsFloor'), WGSL.indexOf('fn hash21'))), 'vsFloor 不读实例');
  assert.equal([...WGSL.matchAll(/const QUAD : array<vec2f, 6>/g)].length, 1, '实例用 6 顶点（两个三角形）的四边形');
});
