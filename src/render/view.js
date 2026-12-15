// 两种渲染器共用的画布尺寸同步与视图计算
export function syncSize(canvas, r) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
  const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
  if (w !== r.width || h !== r.height || dpr !== r.dpr) {
    r.width = w; r.height = h; r.dpr = dpr;
    canvas.width = w; canvas.height = h;
    return true;
  }
  return false;
}

/**
 * 把竞技场居中放入"可用区域"
 * @param {{width:number, height:number, dpr:number}} r
 * @param {{left:number, right:number, top:number, bottom:number}} [insetCss] 四周被 HUD 面板占用的 CSS 像素
 */
export function computeView(r, worldW, worldH, insetCss) {
  const dpr = r.dpr;
  const inset = insetCss || { left: 16, right: 16, top: 16, bottom: 16 };
  const availW = Math.max(10, r.width - (inset.left + inset.right) * dpr);
  const availH = Math.max(10, r.height - (inset.top + inset.bottom) * dpr);
  const scale = Math.min(availW / worldW, availH / worldH);
  const ox = inset.left * dpr + (availW - worldW * scale) / 2;
  const oy = inset.top * dpr + (availH - worldH * scale) / 2;
  return {
    scale, ox, oy, dpr,
    cssScale: scale / dpr, cssOx: ox / dpr, cssOy: oy / dpr, // 供 HTML 标签定位
  };
}
