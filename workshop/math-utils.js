// 皮影手台 2.0 · 底层数学模块（纯逻辑，零 DOM 依赖）
// 约定：
// - 世界坐标 (x, y)，y 轴向下；角度统一用「度」，正值 = 顺时针（与 SVG transform 同口径）。
// - Entity 形状：{ id, x, y, w, h, rot, anchors: [{ id, lx, ly }] }，(x, y) 是零件中心。
// - Anchor 的 (lx, ly) 是相对零件中心的本地坐标，未旋转。

const DEG2RAD = Math.PI / 180;

// 默认挂载吸附阈值（px）。2.0 新定，UI 阶段可整体调大调小。
export const MOUNT_THRESHOLD = 12;

// 舞台断言通过阈值：并集落在画布内的比例 >= 0.8
export const STAGE_PASS_RATIO = 0.8;

// 本地偏移按实体旋转后落到世界轴向的偏移量（只旋转，不平移）
export function rotatePoint(lx, ly, rotDeg = 0) {
  const r = rotDeg * DEG2RAD;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [lx * c - ly * s, lx * s + ly * c];
}

// 关节点的世界坐标 = 实体中心 + 本地偏移旋转到世界的量
export function anchorWorld(entity, anchor) {
  const [dx, dy] = rotatePoint(anchor.lx, anchor.ly, entity.rot ?? 0);
  return { x: entity.x + dx, y: entity.y + dy };
}

// 单个实体旋转后的精确包围盒（先转四角，再取 min/max）
export function getEntityBBox(entity) {
  const hw = entity.w / 2;
  const hh = entity.h / 2;
  const rot = entity.rot ?? 0;
  const corners = [
    rotatePoint(-hw, -hh, rot),
    rotatePoint(hw, -hh, rot),
    rotatePoint(hw, hh, rot),
    rotatePoint(-hw, hh, rot),
  ];
  return {
    x0: Math.min(...corners.map(p => p[0])) + entity.x,
    y0: Math.min(...corners.map(p => p[1])) + entity.y,
    x1: Math.max(...corners.map(p => p[0])) + entity.x,
    y1: Math.max(...corners.map(p => p[1])) + entity.y,
  };
}

// 多个矩形并集面积：按 x 切片 + y 区间合并（沿用 Phase 5 算法）
export function getUnionArea(rects) {
  const xs = [...new Set(rects.flatMap(r => [r.x0, r.x1]))].sort((p, q) => p - q);
  let area = 0;
  for (let i = 0; i + 1 < xs.length; i++) {
    const xa = xs[i];
    const xb = xs[i + 1];
    const iv = rects
      .filter(r => r.x0 <= xa && r.x1 >= xb)
      .map(r => [r.y0, r.y1])
      .sort((p, q) => p[0] - q[0]);
    let len = 0;
    let cur = null;
    for (const [y0, y1] of iv) {
      if (!cur) { cur = [y0, y1]; continue; }
      if (y0 <= cur[1]) cur[1] = Math.max(cur[1], y1);
      else { len += cur[1] - cur[0]; cur = [y0, y1]; }
    }
    if (cur) len += cur[1] - cur[0];
    area += len * (xb - xa);
  }
  return area;
}

// 舞台断言：所有实体包围盒的并集，落在画布 [0,0,canvasW,canvasH] 内的面积比率
export function calculateStageRatio(entities, canvasW, canvasH) {
  const boxes = entities.map(getEntityBBox);
  const union = boxes.reduce(
    (b, r) => ({
      x0: Math.min(b.x0, r.x0), y0: Math.min(b.y0, r.y0),
      x1: Math.max(b.x1, r.x1), y1: Math.max(b.y1, r.y1),
    }),
    { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity },
  );
  const clipped = boxes
    .map(r => ({
      x0: Math.max(r.x0, 0), y0: Math.max(r.y0, 0),
      x1: Math.min(r.x1, canvasW), y1: Math.min(r.y1, canvasH),
    }))
    .filter(r => r.x1 > r.x0 && r.y1 > r.y0);
  const ua = getUnionArea(boxes);
  const ia = getUnionArea(clipped);
  const ratio = ua > 0 ? ia / ua : 1;
  return {
    canvas: [canvasW, canvasH],
    union: boxes.length ? union : null,
    unionArea: ua,
    insideArea: ia,
    ratio,
    pass: ratio >= STAGE_PASS_RATIO,
  };
}

// 挂载断言：两个世界坐标关节点的距离是否达到吸附阈值
export function checkMountDistance(anchorA, anchorB, threshold = MOUNT_THRESHOLD) {
  const dist = Math.hypot(anchorA.x - anchorB.x, anchorA.y - anchorB.y);
  return {
    dist,
    threshold,
    pass: Number.isFinite(dist) && dist <= threshold,
  };
}

// ---- 以下从 1.0（8b5ca6c2 皮影手台-测试树.html）剥离的纯算法 ----

// 2×3 仿射矩阵（与 ctx.transform / SVG matrix 同序），1.0 零件层级链的核心
export const ID = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

export function mul(m1, m2) {
  return {
    a: m1.a * m2.a + m1.c * m2.b,
    b: m1.b * m2.a + m1.d * m2.b,
    c: m1.a * m2.c + m1.c * m2.d,
    d: m1.b * m2.c + m1.d * m2.d,
    e: m1.a * m2.e + m1.c * m2.f + m1.e,
    f: m1.b * m2.e + m1.d * m2.f + m1.f,
  };
}

// 矩阵点变换（1.0 L1287 原样）
export function applyMatrix(m, x, y) {
  return [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f];
}

export function invert(m) {
  const det = m.a * m.d - m.b * m.c;
  if (!det) return ID;
  return {
    a: m.d / det, b: -m.b / det, c: -m.c / det, d: m.a / det,
    e: (m.c * m.f - m.d * m.e) / det, f: (m.b * m.e - m.a * m.f) / det,
  };
}

// 绕任意点旋转的矩阵（1.0 pieceMatrix 的自变换部分；角度为度）
export function rotAbout(cx, cy, deg) {
  const r = deg * DEG2RAD;
  const c = Math.cos(r), s = Math.sin(r);
  return {
    a: c, b: s, c: -s, d: c,
    e: cx - c * cx + s * cy,
    f: cy - s * cx - c * cy,
  };
}

// 录制落帧贴拍点（1.0 snapBeat L1420 的纯函数版）：距最近拍点 <= tol 时吸附；
// avoid = 上一帧的 t：吸上去会和上一帧撞在一起时，这一帧就不吸，别白丢一帧（1.0 L1425 分支）
export function snapBeat(t, beats, tol, avoid) {
  let best = null;
  for (const b of beats) {
    const d = Math.abs(b - t);
    if (d <= tol && (!best || d < Math.abs(best - t))) best = b;
  }
  if (best === null) return t;
  return avoid !== undefined && Math.abs(avoid - best) < 1e-4 && Math.abs(avoid - t) >= 1e-4 ? t : best;
}

// 定种子随机：1.0 flowRand（L1356-1359）mulberry32 原样，导出/回放逐帧可复现
export function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// FNV-1a：件名 -> 32 位种子（1.0 hashStr L1351-1355）
export function hashStr(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

// 定种子拍向（1.0 beatDirOf L1394）：同一件、同一拍，方向永远一样
export function beatDirOf(id, index) {
  return seededRandom(hashStr(id) ^ Math.imul(index + 1, 0x9E3779B9))() < 0.5 ? -1 : 1;
}

// 气口层（1.0 flowJit L1362 + beatOff L1409 的合成版，单位=度）：
// 种子正弦对（低频大摆 0.3~0.8Hz/0.3~1.2° + 高频细抖 2~4Hz/0.1~0.3°）
// + 拍点 sin·exp 衰减包络（w=8+swing*0.06，峰值≈5°，10.3°*s*beat/50）。
// 纯函数：同一 (t, seed) 永远抖出同一个角。amp=零件权重（梢部大、躯干≈0）。
// 种子与 1.0 flowJit L1368 逐字对齐：hashStr(key) ^ ((clipIdx+1)*0x9E3779B9)。
const FLOW_CACHE = new Map();
export function flowOffset(t, seed, amp = 1, beatList = [], clipIdx = 0) {
  if (!amp) return 0;
  const key = String(seed);
  const seedVal = (hashStr(key) ^ Math.imul(clipIdx + 1, 0x9E3779B9)) >>> 0;
  let par = FLOW_CACHE.get(seedVal);
  if (!par) {
    const r = seededRandom(seedVal);
    par = {
      f1: 0.3 + r() * 0.5, a1: 0.3 + r() * 0.9,
      f2: 2 + r() * 2, a2: 0.1 + r() * 0.2,
      p1: r() * 6.2832, p2: r() * 6.2832,
    };
    if (FLOW_CACHE.size > 256) FLOW_CACHE.clear();
    FLOW_CACHE.set(seedVal, par);
  }
  let deg = Math.sin(6.2832 * par.f1 * t + par.p1) * par.a1
          + Math.sin(6.2832 * par.f2 * t + par.p2) * par.a2;
  if (beatList.length) {
    const w = 8 + 55 * 0.06;                       // 1.0 L1410: w = 8 + ctrl.swing*.06，ctrl.swing 默认 55 → 11.3
    let s = 0;
    for (let i = 0; i < beatList.length; i++) {
      const d = t - beatList[i];
      if (d < 0) break;
      if (d > 0.6) continue;
      s += beatDirOf(key, i) * Math.sin(w * d) * Math.exp(-d / 0.16);
    }
    deg += s * 10.3;                               // 1.0 L1418: s·degrees(10.3)·(ctrl.beat/50)，beat 默认 50 → 系数 10.3，峰值≈5°
  }
  return deg * amp;
}

// 跨度相对阈值（1.0 用 design.span 的比例做容差，如 span*.06）：随零件尺寸缩放，代替绝对像素
export function spanThreshold(span, k = 0.06) {
  return span * k;
}

// ---- 最小乙：1.0 操纵杆（rodWorld / initRods / 两质点弹簧）逐字移植 ----
// 接口口径与 1.0 相同：角度全部用弧度、坐标用设计系；2.0 侧（timeline/render）负责度↔弧度换算。

// 杆向与杆长（1.0 initRods L1313-1328 的纯函数版）：
// com=件心(设计系) anchor=铆钉(设计系) box=静置包围盒 parentCom=父件心(没有传 null) design={center:[cx,cy],span}
export function rodSetup({ com, box, parentCom }, design) {
  let dx = com[0] - design.center[0];
  let dy = com[1] - design.center[1];
  if (Math.hypot(dx, dy) < design.span * 0.06) {              // 1.0 L1319：正好在中心的，改成从父件那边指出去
    dx = com[0] - (parentCom ? parentCom[0] : design.center[0]);
    dy = com[1] - (parentCom ? parentCom[1] : design.center[1]);
  }
  if (Math.hypot(dx, dy) < 1e-3) { dx = 0; dy = -1; }         // 1.0 L1323
  const rodAng = Math.atan2(dy, dx);
  const size = Math.max(box.x1 - box.x0, box.y1 - box.y0);
  const rodLen = Math.min(Math.max(size * 1.6, design.span * 0.20), design.span * 0.55);   // 1.0 L1325-1326
  return { rodAng, rodLen };
}

// 1.0 rodWorld L1329-1338 逐字移植（纯函数版）：
// parentWorld=父链世界矩阵(含 rig)；p={anchor:[x,y], rodAng, angle(弧度，含 baked+flowJit), rodLen}；
// flowJitVal=杆的微晃(弧度, 1.0 用 'rod:'+id 种子)；tipLag=把手-本节角差(1.0 L1334 的 g.tip-g.theta)；rodLenCtrl=ctrl.rodLen
export function rodWorld(p, parentWorld, flowJitVal = 0, tipLag = 0, rodLenCtrl = 1) {
  const pivot = applyMatrix(parentWorld, p.anchor[0], p.anchor[1]);
  const dir = p.rodAng + p.angle + flowJitVal + tipLag;
  const len = p.rodLen * rodLenCtrl;
  const handle = applyMatrix(
    parentWorld,
    p.anchor[0] + Math.cos(dir) * len,
    p.anchor[1] + Math.sin(dir) * len,
  );
  return { pivot, handle };
}

// 两质点弹簧杆的末端追手（1.0 advanceGrabOne L2568-2572 逐字，抽成定长序列版）：
// desired=每格(FIXED_DT)的目标角序列(弧度)，rodFollow=ctrl.rodFollow(默认 .6)；返回 tip 角序列
export function rodTipSeries(desired, rodFollow = 0.6) {
  const kTip = 0.2 + 0.2 * rodFollow;
  let tip = desired[0];
  let tipV = 0;
  const out = [];
  for (let i = 0; i < desired.length; i++) {
    tipV = (tipV + (desired[i] - tip) * kTip) * 0.85;
    tip += tipV;
    out.push(tip);
  }
  return out;
}

// One Euro Filter（1.0 L2623-2637 逐字）：慢的时候狠滤（不抖），快的时候放开（不拖）。
// 摄像头手势的每一路坐标都要过一次；dt 是相邻两帧的秒差，reset() 用于手离开画面后重新接管。
export function oneEuro(minCutoff = 1.0, beta = 0.007, dCutoff = 1.0) {
  const alpha = (cutoff, dt) => { const r = 2 * Math.PI * cutoff * dt; return r / (r + 1); };
  let xPrev = null, dxPrev = 0;
  return {
    reset() { xPrev = null; dxPrev = 0; },
    filter(x, dt) {
      if (xPrev === null) { xPrev = x; dxPrev = 0; return x; }
      const d = (x - xPrev) / dt;
      dxPrev += (d - dxPrev) * alpha(dCutoff, dt);
      xPrev += (x - xPrev) * alpha(minCutoff + beta * Math.abs(dxPrev), dt);
      return xPrev;
    }
  };
}
