// 离幕距离 z：0=贴幕（渲染与现状逐像素一致），1=最远（放大 1.5×、高斯模糊、变淡 75%）。
// 纯渲染维度：不进物理、不进姿势快照——杆几何/认领/键帧位姿仍活在基础世界坐标里，
// 画面层按「角色包围盒中心」做包装变换。slot 口径与 archive 一致：零件 id 尾缀 #N ⇒ slot=N-1。
const SCALE_K = 0.5;      // scale = 1 + 0.5·z
const BLUR_K = 8;         // stdDeviation = 8·z
const DIM_K = 0.25;       // opacity = 1 - 0.25·z
const EASE_RATE = 0.15;   // 手势松开后每秒回 0

const clamp01 = v => Math.max(0, Math.min(1, v));

export const scaleOf = z => 1 + SCALE_K * z;
export const blurOf = z => BLUR_K * z;
export const opacityOf = z => 1 - DIM_K * z;

// 掌宽→离幕：手离镜头越远掌宽越小、z 越大（标定瞬间掌宽为基准）
export const zFromPalm = (calibPw, pw) => clamp01((calibPw - pw) / calibPw * 2.5);

let sliderZ = 0;                    // 滑杆值：无手势覆盖的角色都用它
const gest = new Map();             // slot -> { z, easing }

// 登台后的槽位以「台上清单登记的这一件属于哪一副」为准（#28 逐树成副后零件 id 不带尾缀，光看 id 猜不出）。
// 未登记＝台下/旧 clip/选角两副：仍按 #N 尾缀口径，与第一期逐字同路。
let idSlot = null;
export function setIdSlotTable(map) { idSlot = map && map.size ? map : null; }

export function slotOf(id) {
  if (idSlot) {
    const s = idSlot.get(id);
    if (s !== undefined) return s;
  }
  const m = /#(\d+)$/.exec(id);
  return m ? +m[1] - 1 : 0;
}

export function zOf(slot) {
  const g = gest.get(slot);
  return g ? g.z : sliderZ;
}

// 当前实体集合里是否存在 z>0：全 0 时渲染走原路径（不加 transform/filter/opacity）
export function depthMap(entityIds) {
  const zs = new Map();
  let any = false;
  for (const id of entityIds) {
    const s = slotOf(id);
    if (!zs.has(s)) {
      const z = zOf(s);
      zs.set(s, z);
      if (z > 0) any = true;
    }
  }
  return any ? zs : null;
}

// —— 两路输入 + 「最近操作为准」仲裁 ——
export function setFromSlider(z) {
  sliderZ = clamp01(z);
  gest.clear();                     // 滑杆被手动拖动即整体切回滑杆
}

export function setFromGesture(slot, z) {
  gest.set(slot, { z: clamp01(z), easing: false });
}

export function releaseGesture(slot) {
  const g = gest.get(slot);
  if (g) g.easing = true;
}

// 手势接管期间滑杆不该把值盖掉：查询滑杆现值给 UI/探针用
export const sliderValue = () => sliderZ;
export function isGestureHeld(slot) { const g = gest.get(slot); return !!g && !g.easing; }

// 每帧推进缓出；返回是否仍在缓动中
export function step(dt) {
  let busy = false;
  for (const [slot, g] of [...gest]) {
    if (!g.easing) continue;
    g.z = Math.max(0, g.z - EASE_RATE * dt);
    if (g.z <= 0) gest.delete(slot);   // 回到 0 后控制权交还滑杆
    else busy = true;
  }
  return busy;
}

// —— 录制/回放口径：与 keys[i].rot 同一时钟存取 ——
export function snapshot() {
  const g = [];
  for (const [slot, v] of gest) g.push([slot, v.z]);
  return { s: sliderZ, g };
}

export function restore(snap) {
  if (!snap) {                        // 老 clip 无 z 轨：一律贴幕
    sliderZ = 0;
    gest.clear();
    return;
  }
  sliderZ = snap.s ?? 0;
  gest.clear();
  for (const [slot, z] of snap.g ?? []) gest.set(slot, { z, easing: false });
}

export function clearAll() {
  sliderZ = 0;
  gest.clear();
}

// —— 渲染层登记的「画面真值」：包装缩放后的包围盒（events 命中测试反解用）——
// slot -> { cx, cy, s, x0, y0, x1, y1 }：x0..y1 为基础世界系包围盒，cx/cy 为缩放原点
const layout = new Map();
export function setDepthLayout(entries) {
  layout.clear();
  for (const [slot, box] of entries) layout.set(slot, box);
}
export const getDepthLayout = () => [...layout];
// 屏幕点→基础世界点：落在哪个角色的「离幕后画面框」（基础包围盒按 s 放大后的那一份）里
// 就按那个角色的 scale 反解；都不在则原样
export function toBasePoint(x, y) {
  for (const L of layout.values()) {
    const bx0 = L.cx + (L.x0 - L.cx) * L.s, bx1 = L.cx + (L.x1 - L.cx) * L.s;
    const by0 = L.cy + (L.y0 - L.cy) * L.s, by1 = L.cy + (L.y1 - L.cy) * L.s;
    if (x >= bx0 && x <= bx1 && y >= by0 && y <= by1) {
      if (L.s === 1) return { x, y };
      return { x: L.cx + (x - L.cx) / L.s, y: L.cy + (y - L.cy) / L.s };
    }
  }
  return { x, y };
}
