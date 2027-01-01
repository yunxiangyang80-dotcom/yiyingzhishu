// 演影档的「看得见的幕布」＝「皮影走得到的舞台」。
// 造影档逐字不动（viewBox 0 0 1920 1080）；只有演影档按影窗卡片的实际比例把视野撑开：
// 卡片比 16:9 横，就左右各多露出一截幕布；比 16:9 竖，就上下多露一截。短边方向永远盖住设计区，
// 所以原创皮影既不拉伸也不裁切，只是不再在两侧空出「看得见却走不到」的带子（旧版那两道屏风竖线）。
// 录制侧（recorder.renderStageToCanvas）把导出帧钉回设计区，正式舞台画面仍是那 1920×1080 的幕布。
const DESIGN = { w: 1920, h: 1080 };
let view = { x0: 0, y0: 0, w: DESIGN.w, h: DESIGN.h, perUnit: 1, widened: false };
let framing = DESIGN;

export const stageView = () => view;
export const designView = () => ({ x0: 0, y0: 0, w: DESIGN.w, h: DESIGN.h, perUnit: 1, widened: false });

export function setStageFraming(w = DESIGN.w, h = DESIGN.h) {
  framing = { w: Math.max(DESIGN.w, w), h: Math.max(DESIGN.h, h) };
}

function apply(svg, next) {
  svg.setAttribute('viewBox', `${next.x0} ${next.y0} ${next.w} ${next.h}`);
  view = next;
  return view;
}

// on=false（造影档/退出演影）＝视野收回设计区，一切照旧。
export function syncStageView(on) {
  const svg = document.getElementById('canvas');
  if (!svg) return view;
  if (!on) return apply(svg, designView());
  const r = svg.getBoundingClientRect();
  if (!(r.width > 0 && r.height > 0)) return view;
  const aspect = r.width / r.height;
  const w = Math.ceil(Math.max(framing.w, framing.h * aspect));
  const h = Math.ceil(Math.max(framing.h, framing.w / aspect));
  const next = {
    x0: Math.round((DESIGN.w - w) / 2), y0: Math.round((DESIGN.h - h) / 2),
    w, h, perUnit: r.width / w, widened: w !== DESIGN.w || h !== DESIGN.h,
  };
  return apply(svg, next);
}

// 实时量一次（探针与 resize 用）：不改变当前 viewBox，只把此刻真实可见的用户单位范围交出去。
export function measureStageView() {
  const svg = document.getElementById('canvas');
  const r = svg && svg.getBoundingClientRect ? svg.getBoundingClientRect() : null;
  if (!r || !(r.width > 0)) return view;
  const m = svg.getScreenCTM ? svg.getScreenCTM() : null;
  const perUnit = m && m.a > 0 ? m.a : Math.min(r.width / view.w, r.height / view.h);
  return { ...view, perUnit };
}
