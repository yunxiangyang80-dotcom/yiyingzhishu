// 皮影手台 2.0 · 摄像头手势（第三期）
// 口径：本文件是「另一路输入」。掌心位置走 startBodyDragFor——整副在水平面跟随，
// 拇指/食指/中指尖相对掌心的位移用合成 pointerId（gesture-x）调物理层的 startRodGrab / updateGrabAt / releaseGrab，
// 固定接主杆（红）/副杆 A（青绿）/副杆 B（金黄）；无名指与小指不参与。
// PART C §2：每根杆在统一物理坐标系里长度恒定（玩家建档时设的那个数）。手指的两个分量都算输入——
//   绕操纵点的方位角＝改变杆角；沿杆轴的推拉＝沿定长杆推移操纵点，由 physics.applyRodGive 依次交给
//   本节限位、上游可动关节、整副平移（幕布 rigLimits 就是天然可达边界），够不着的那一截如实记成 lenErr，
//   实际杆头不追着指尖伸缩；xregion 另画屏幕上的视觉连线。
// PART C §3：整手移动＝掌心那路带动整体；各指相对掌心的运动＝各自那根杆的局部动作。
// PART C §4：一只手最多控一副、一副最多接受一只手；未绑定的手一个字节都写不进来（physics 侧按手别硬闸）。
// 识别到手即自动建档绑定，不再要求张开/捏合这类前置手势；张开只是留着当「立刻重新对表」的快捷入口。
// 手和鼠标走同一套认领、驱动、释放接口，谁先按住那根签都算数。
// 全本地离线：模型与 wasm 都从 ./assets/ 读，运行期不发任何外网请求（见 blockEgress）。
import { state } from './store.js';
import { oneEuro } from './math-utils.js';
import {
  startRodGrab, updateGrabAt, releaseGrab, reanchorGrab,
  startBodyDragFor, updateBodyDrag, endBodyDrag,
  liveRodGeom, stagedActors, isStageActive, grabsInfo,
} from './physics.js';
import { zFromPalm, setFromGesture, releaseGesture } from './depth.js';
import * as xregion from './xregion.js';
import { stageView } from './stageView.js';

// —— 常量（口径照 v1 L2819-2828）——
const LM = { WRIST: 0, THUMB_TIP: 4, INDEX_MCP: 5, INDEX_TIP: 8, MIDDLE_MCP: 9, MIDDLE_TIP: 12, RING_MCP: 13, RING_TIP: 16, PINKY_MCP: 17, TIPS: [4, 8, 12, 16, 20] };
const ROLE_LM = [LM.THUMB_TIP, LM.INDEX_TIP, LM.MIDDLE_TIP];    // 固定接主杆、副杆 A、副杆 B（拇指/食指/中指）
const ROLE_NAME = ['拇指尖', '食指尖', '中指尖'];
const OPEN_RATIO = 0.9;                                          // 张开（重新对表的手势）：五指尖全都 > 0.9 掌宽
const CALIB_MS = 1500;                                           // 张开保持 1.5 秒 → 立刻按现位置重绑
const AUTO_CALIB_MS = 1200;                                      // 第三阶段：识别到手连续稳定这么久 → 自动建档绑定（不需要任何前置手势）
const LOST_MS = 350;                                             // 手从画面里消失 0.35 秒 → 判定丢失（先进「保持姿态」，不松签）
const HOLD_MS = 2500;                                            // 丢失这么久仍没回来 → 交还给物理自己荡（这段时间里皮影冻在最后稳定姿态）
const DT_MIN = 1 / 240, DT_MAX = 1 / 15;                         // One Euro 的 dt 夹区间：帧间隔再离谱也不许把滤波炸开
const PINCH_MS = 400;                                            // 捏合保持 0.4 秒＝空中开关手（松/抓全部触点）
const PINCH_ENTER = 0.35, PINCH_EXIT = 0.55;                     // 拇食指尖距 / 掌宽：进阈值算捏上，退到外沿才重新武装（迟滞防抖）
const ASSET = { wasm: './assets/mediapipe/wasm', model: './assets/models/hand_landmarker.task' };
const MAX_HANDS = 2;
const HS_CONF = 0.5;      // handedness 标签置信度下限：低于这条不认标签，退回按位置认领
const SWAP_GUARD = 40;    // stage 单位：标签指向的手位比另一只手「自己的位置」还远 40px 以上 → 疑心标签翻转，宁可暂停一拍
const STEP_GUARD = 260;   // stage 单位：无可靠标签的检测最多跨这么大位置去继承上一拍的绑定
const BIND_MS = 120;      // 手位重绑驻留：掌心明确在另一副皮影上方连续这么久才换绑（防拖影过界误换）

let live = true;          // 手势跟随开关：关掉＝立刻抬手，皮子交回物理自己晃（v1 ctrl.camLive）
let gain = 1;             // 灵敏度：手的相对位移放大几倍再交给签子（v1 ctrl.camGain 默认 1）

const cam = {
  on: false, busy: false, landmarker: null, delegate: '', error: '', mod: null, files: null,
  stream: null, video: null, raf: 0, lastTs: 0, detected: 0, fpsMs: 0, labeled: false,
};

// 每只手一条记录：掌心平移独立占一个触点，三个指尖各接一根固定身份的杆。
function newHand(h) {
  return {
    h, pid: ROLE_LM.map((_, r) => `gesture-${h * 3 + r}`), bodyPid: `gesture-body-${h}`,
    actorSlot: null, pieceIds: [null, null, null],
    calibrated: false,
    openFrom: null, seenMs: 0, holding: false, pts: null, open: false, note: '',
    lastPalm: null,                                      // 上一拍这只手掌心在舞台系的位置：handedness 路由的连续性依据
    dispX: null,                                         // PART I §3：这一拍掌心真正画在屏幕上的 CSS 横坐标（坞收起＝null，水平映射退回旧码路）
    dispY: null,                                         // PART 01 §1：同一口径的 CSS 纵坐标，专项探针拿它量「手在屏上真走了多远」
    camX: null,                                          // 同一次采样的「取景变换前」那一片内列：两只手共用自动取景，屏上列会因另一只手而挪，这一列不会
    camY: null,                                          // PART 01 §1：同一口径的那一行，垂直跟手用同一把屏幕尺
    paused: false,                                       // 这一帧判不清这只手属于谁：暂停驱动一拍，抓取原样不动
    calibPw: 0,                                      // 标定瞬间的掌宽：离幕 z 的基准（越小=离镜头越远=离幕越远）
    fPinch: oneEuro(), pinchFrom: null, pinchArmed: true, pinned: false, pinchLastMs: 0,  // 捏合开关手：迟滞状态机
    bindAlt: null, bindAltMs: 0,               // 手位重绑：掌心连续压在另一副空闲皮影上方的起始槽位/时刻
    flash: null, flashMs: 0,                   // 换绑提示：读数里保持 1.2 秒（虚拟时钟），别让控制权转移无声无息
    seenFrom: null,                            // 这只手这一轮连续在场的起点：够 AUTO_CALIB_MS 就自动建档
    held: false,                               // 暂时丢失中：签子不松、姿态不动，手回来接着演
  };
}
let hands = [0, 1].map(newHand);
const grabs = new Map();                                  // 合成 pointerId → { pid, pieceId, fx, fy, lastMs }
let frameGeoms = new Map();                               // 本帧所有杆（pieceId → 几何）：stageLayout 顺手填，认领时按它取把手

// —— 坐标：镜像过的归一化关节点 → 舞台单位（视频按比例铺满**此刻真实可见的视野**、居中，与 clientToStage 同一个 letterbox 口径）——
// PART 01 §4：视野在演影档会随影窗卡片撑开（stageView），这一路必须跟着它算，
// 否则手在屏上走 100 像素、下发给皮影的舞台单位却按 1920 那把旧尺子折算，两个操作区一宽一窄就对不上。
function viewBox() { const v = stageView(); return v.w >= 1 && v.h >= 1 ? v : { x0: 0, y0: 0, w: state.canvas.w, h: state.canvas.h }; }
function mapNorm(nx, ny) {
  const { x0, y0, w: W, h: H } = viewBox();
  const vw = cam.video && cam.video.videoWidth ? cam.video.videoWidth : 1280;
  const vh = cam.video && cam.video.videoHeight ? cam.video.videoHeight : 720;
  const s = Math.min(W / vw, H / vh);
  return [x0 + (W - vw * s) / 2 + nx * vw * s, y0 + (H - vh * s) / 2 + ny * vh * s];
}
function toPoints(lms) { return lms.map(p => mapNorm(1 - p.x, p.y)); }   // x 镜像：本人的左手出现在画面左边

function palmOf(pts) {
  const pw = Math.hypot(pts[LM.INDEX_MCP][0] - pts[LM.PINKY_MCP][0], pts[LM.INDEX_MCP][1] - pts[LM.PINKY_MCP][1]);
  const ids = [LM.WRIST, LM.INDEX_MCP, LM.MIDDLE_MCP, LM.RING_MCP, LM.PINKY_MCP];
  const pc = [0, 1].map(k => ids.reduce((s, i) => s + pts[i][k], 0) / ids.length);
  return { pw, pc };
}
function tipsOpen(pts, pc, pw) { return pw > 0 && LM.TIPS.every(i => Math.hypot(pts[i][0] - pc[0], pts[i][1] - pc[1]) / pw > OPEN_RATIO); }

// —— PART I §3：整副水平位移改按「屏幕像素」这一把尺子 ——
// 数字手画在操作台里（cover 取景＋自动放大 fit.k），皮影画在影窗 SVG 里（meet 落位），两套显示尺度不同：
// 旧口径「掌心在舞台单位里走多少就下发多少」量出来手走 109 个 CSS 像素、皮影只走 34 个（fit.k≈1.45 对 sx.a≈0.49），
// 正是 §3 点名要修的「手移 100px、皮影只移几十像素」。这里改成：手在屏上走 N 个 CSS 像素，皮影主体也走 N 个 CSS 像素。
// 只换比例，不换零点——绝对「把手补到皮影同一列」那一项实测会把整副拽到 ±589.8 的物理夹紧上
// （手被自动取景居中后屏上列本就不等于皮影所在列），越夹越死、还让手静止时皮影继续漂，故一律不做。
// 三指三杆的局部操纵、固定杆长、全局灵敏度 gain 一律走原来的码路。
// 水平位移只吃「这只手自己在取景前那一列里走的那一截」× 当帧屏上合成倍率，逐拍累加：
// 数字档的自动取景把两只手一起框进去，挪其中一只手会让另一只手在屏上的列跟着滑，重框那一刻整幅还会平移——
// 若直接拿实时屏上列算位移，甲的手就把乙的皮影拖走（双手串台），而且取景每帧在变＝玩家没动手、皮影自己走。
// 所以零点与倍率都不进账：camX 是取景变换之前的列（重框不动它），每拍只加「自己走的 ΔcamX × 当帧屏上合成倍率 m」。
// m 取当帧而不是建档那一刻冻住：冻住的那版实测在一段行程里越拉越开（90 舞台单位之后偏到 1.28×），
// 因为自动放大本身随手在画面里的大小连续变化，屏上 1:1 说的是**此刻画面上**的那把尺子。
// 倍率用 m＝follow + k(1−follow) 而不是 k：自动取景会跟着手挪，屏上的手实际只走这么多——
// 实测中央 k≈0.97／靠边 k≈0.58／手心占满取景框 k≈1.545，只乘 k 时皮影在放大侧多走 28%、在缩小侧少走 33%
// （手都到画面边了，皮影还停在幕布边之前），换成 m 两个方向才落在屏上同一把尺子上。
// PART 01 §1：横竖一律换成这把屏幕尺。旧版只给水平装了它，垂直仍按「掌心在舞台单位里走多少」下发——
// 数字手画在操作台里（cover 取景＋自动放大到 k≈1.5，最高 5.4），皮影画在影窗 SVG 里（meet 落位），
// 两套显示尺度不同：手在屏上抬一大截，皮影只挪一小截，而且很快就顶死在幕布上下边（实测手从 240 走到 540，
// 皮影已经贴住 −234 那条限）。现在两轴同一句话：手在屏上走 N 个 CSS 像素，皮影主体也走 N 个 CSS 像素。
// 与水平同一处道理：零点与倍率都不进账，只累加「这只手自己在取景前那一行里走的那一截」× 当帧合成倍率，
// 免得自动取景重框那一刻把另一只手的皮影拖走（双手串台）。
function screenAcc(t, hand) {
  if (t.dispX === null || !Number.isFinite(hand.camX)) return null;
  const m = handMode === 'digital' ? (handFit().m || 1) : 1;
  if (t.camX1 === null) t.camX1 = hand.camX;
  if (hand.camX !== t.camX1) {
    t.acc += (hand.camX - t.camX1) * m;
    t.camX1 = hand.camX;
  }
  if (t.camY1 === null) t.camY1 = hand.camY;
  if (Number.isFinite(hand.camY) && hand.camY !== t.camY1) {
    t.accY += (hand.camY - t.camY1) * m;
    t.camY1 = hand.camY;
  }
  return { x: t.acc, y: Number.isFinite(t.accY) ? t.accY : null };
}
function stageXform() {
  const svg = byId('canvas');
  const m = svg && svg.getScreenCTM ? svg.getScreenCTM() : null;
  if (m && m.a > .02) return { a: m.a, e: m.e };                       // 舞台单位 → 页面 CSS 像素
  const r = svg && svg.getBoundingClientRect ? svg.getBoundingClientRect() : null;
  const a = r && r.width ? r.width / viewBox().w : 1;
  return { a, e: r ? r.left : 0 };
}

// —— 台上的杆：物理层给每根杆固定 main/left/right 身份，手指只认身份，不认运动中把手的位置 ——
function stageLayout() {
  const geoms = liveRodGeom();
  frameGeoms = new Map(geoms.map(g => [g.pieceId, g]));
  return stagedActors().map(a => {
    const mine = geoms.filter(g => a.rodPieceIds.includes(g.pieceId));
    return { ...a, geoms: mine };
  }).filter(a => a.geoms.length);
}
function rolePieces(geoms) {
  const side = name => geoms.find(g => g.side === name)?.pieceId ?? null;
  return [side('main'), side('left'), side('right')];
}
// —— 手位归属：掌心到「这副皮影杆根质心」的距离最近者即这一块地盘 ——
// PART C §4：排他窗与「保持姿态」窗严格对齐。出画 0.35 秒进的是 held（签子一根都没松，皮影冻在最后姿态），
// 这段时间这只手还占着那一副——别人不许趁它挡了一下镜头就把影抢走；只有真过了 HOLD_MS 交还给物理，座位才空出来。
function centroidOf(a) {
  const n = a.geoms.length || 1;
  return [a.geoms.reduce((s, g) => s + g.x1, 0) / n, a.geoms.reduce((s, g) => s + g.y1, 0) / n];
}
function occupantOf(slot, hand, now) {
  // held＝「暂时丢失、还占着座位」：这段（LOST_MS..HOLD_MS）里签子一根没松，别人压上来也不算空地；
  // 只有 idleHand 真按 HOLD_MS 交还给物理（held 清零）之后，这一副才重新可抢。
  return hands.find(o => o !== hand && o.calibrated && o.actorSlot === slot && (o.held || now - o.seenMs <= LOST_MS)) || null;
}
function actorNear(pc, layout) {
  let best = null, bd = Infinity;
  for (const a of layout) {
    const c = centroidOf(a);
    const d = Math.hypot(pc[0] - c[0], pc[1] - c[1]);
    if (d < bd) { bd = d; best = a; }
  }
  return best;
}
function actorFor(hand, pts, layout, now) {
  const best = actorNear(palmOf(pts).pc, layout);
  if (!best) { hand.note = '台上没有带杆的皮影：先「登台表演」并选角。'; return null; }
  const taken = occupantOf(best.slot, hand, now);
  if (taken) { hand.note = `「${best.name}」已被另一只手占着：把手挪到隔壁那个字再张开。`; return null; }
  hand.note = '';
  return best;
}
// 换绑：松开这一只手现在的一切触点，锚点清零——下一拍 stepHand 的补抓循环会按新副的
// 把手现位置重新落锚（zero=当前指尖），落地即「手怎么动它怎么动」，不产生位移跳变。
function switchBind(hand, a, now) {
  const old = hand.actorSlot;
  releaseGrabs(hand);
  if (old) releaseGesture(old - 1);
  hand.actorSlot = a.slot;
  hand.pieceIds = rolePieces(a.geoms);
  hand.bindAlt = null;
  hand.flash = `手位换绑：现在控制「${a.name}」`; hand.flashMs = now;
  hand.note = hand.flash;
}

// —— 触点：只借物理层那几个口，别的什么都不碰 ——
function grabBody(hand, pts) {
  const actor = stagedActors().find(a => a.slot === hand.actorSlot);
  if (!actor?.bodyDragging) grabs.delete(hand.bodyPid);
  if (grabs.has(hand.bodyPid)) return;
  const p = palmOf(pts).pc;
  if (!startBodyDragFor(hand.bodyPid, hand.actorSlot, p[0], p[1])) return;
  grabs.set(hand.bodyPid, {
    pid: hand.bodyPid, kind: 'body', pieceId: 'body', fx: oneEuro(), fy: oneEuro(),
    anchor: p, zero: p, lastMs: 0,
    dispX: Number.isFinite(hand.dispX) ? hand.dispX : null,   // 建档这一刻量得到屏上列＝这一路走屏幕尺子；量不到＝逐字走旧码路
    camX1: hand.camX, acc: 0, camY1: hand.camY, accY: 0,      // 逐拍累加的「屏上走了多少 CSS 像素」，零点在建档这一刻
  });
}
function grabOne(hand, r, target, pts) {
  const pid = hand.pid[r];
  const onStage = grabsInfo();
  const old = grabs.get(pid);
  if (old && !onStage.some(g => g.pid === pid)) grabs.delete(pid);
  if (grabs.has(pid) || !target) return;
  if (onStage.some(g => g.id === target && g.pid !== pid)) {
    if (r === 0) hand.note = '主杆已被鼠标占用：手先让位，鼠标松开后下一拍自动接回。';
    return;
  }
  const p = pts[ROLE_LM[r]];
  const pc = palmOf(pts).pc;
  const geom = frameGeoms.get(target);
  if (!geom) return;
  // 从把手现在的位置认领：下去那一下不产生任何角度跳变（v1 camGrabPointer 同一句道理）
  if (!startRodGrab(pid, target, geom.x2, geom.y2)) return;
  grabs.set(pid, {
    pid, kind: 'rod', pieceId: target, fx: oneEuro(), fy: oneEuro(),
    anchor: [geom.x2, geom.y2], zero: p,
    palmZero: pc, pivotZero: [geom.x1, geom.y1], lastMs: 0,
  });
}
// 手回来接着演：触点一个都不松，只把「零点」对到当前位置——
// 掌心零点=现在掌心，杆把手零点=现在杆头，指尖零点=现在指尖。于是这一拍下发的位移增量恒为 0，
// 皮影从被冻住的那个姿态平滑接手，不会从手消失前的位置弹一下。
function reanchor(hand, pts) {
  const pc = palmOf(pts).pc;
  if (grabs.has(hand.bodyPid)) { endBodyDrag(hand.bodyPid); grabs.delete(hand.bodyPid); }
  grabBody(hand, pts);                                       // 整副：从掌心现在的位置接着拖，目标=当前 rig
  for (let r = 0; r < 3; r++) {
    const t = grabs.get(hand.pid[r]);
    if (!t) continue;
    const geom = frameGeoms.get(t.pieceId);
    if (!geom) continue;
    reanchorGrab(t.pid, geom.x2, geom.y2);                   // 签子：把「手在这儿 ↔ 杆头在这儿」重新对齐，零跳变
    t.zero = pts[ROLE_LM[r]];
    t.anchor = [geom.x2, geom.y2];
    t.palmZero = pc;
    t.pivotZero = [geom.x1, geom.y1];
    t.fx = oneEuro(); t.fy = oneEuro();
  }
  hand.calibPw = palmOf(pts).pw || hand.calibPw;
  hand.fPinch = oneEuro();
}
function driveBody(hand, pts, now) {
  const t = grabs.get(hand.bodyPid);
  if (!t) return;
  const p = palmOf(pts).pc;
  const dt = Math.max(DT_MIN, Math.min(DT_MAX, t.lastMs ? (now - t.lastMs) / 1000 : 1 / 60));
  t.lastMs = now;
  const acc = screenAcc(t, hand);
  const fyScreen = acc !== null && acc.y !== null;
  const sx = stageXform();
  const fy = fyScreen ? t.fy.filter(t.anchor[1] + acc.y / sx.a * gain, dt)
    : t.fy.filter(t.anchor[1] + (p[1] - t.zero[1]) * gain, dt);      // 量不到掌心那一行＝逐字走旧码路
  let fx;
  if (acc !== null) {
    // 屏上同距离＝皮影走同样的屏上距离：除以影窗 SVG 的实时缩放 sx.a 把 CSS 像素折回舞台单位，再乘灵敏度
    fx = t.fx.filter(t.anchor[0] + acc.x / sx.a * gain, dt);
  } else {
    fx = t.fx.filter(t.anchor[0] + (p[0] - t.zero[0]) * gain, dt);       // 量不到掌心那一列（坞收起/角落小窗）＝逐字走旧码路
  }
  t.tx = fx; t.ty = fy;
  updateBodyDrag(t.pid, fx, fy);
}
function driveOne(hand, r, pts, now) {
  const t = grabs.get(hand.pid[r]);
  if (!t) return;
  let p = pts[ROLE_LM[r]];
  const geom = frameGeoms.get(t.pieceId);
  if (!geom) return;
  const pc = palmOf(pts).pc;
  p = [p[0] - pc[0] + t.palmZero[0] + geom.x1 - t.pivotZero[0],
    p[1] - pc[1] + t.palmZero[1] + geom.y1 - t.pivotZero[1]];
  const dt = Math.max(DT_MIN, Math.min(DT_MAX, t.lastMs ? (now - t.lastMs) / 1000 : 1 / 60));
  t.lastMs = now;
  const x = t.anchor[0] + (p[0] - t.zero[0]) * gain;
  const y = t.anchor[1] + (p[1] - t.zero[1]) * gain;
  const fx = t.fx.filter(x, dt), fy = t.fy.filter(y, dt);
  t.tx = fx; t.ty = fy;                     // 这一拍真正下发的那个点：#28 映射提示按它画线
  updateGrabAt(t.pid, fx, fy);         // 走的还是鼠标那只手指那套数学
}
function dropHand(hand) {
  releaseGrabs(hand);
  hand.pinned = false; hand.pinchArmed = true; hand.pinchFrom = null;
  hand.bindAlt = null; hand.bindAltMs = 0;
  hand.flash = null;
  hand.held = false; hand.seenFrom = null;                         // 这只手「这一轮在场」的账作废：回来要重新稳定这么久才建档
  hand.lastPalm = null;                                  // 这只手「上一拍在哪」作废：下次来的是不是同一只，得重新按标签认
  if (hand.actorSlot) releaseGesture(hand.actorSlot - 1);   // 离幕松手：不再跟手，缓缓回贴幕（滑杆接管）
}

// —— 捏合=空中开关手：拇食指尖并拢保持 0.4s 松开这只有的一切触点（含整副与三根杆），脱离再捏 0.4s 全部抓回 ——
function releaseGrabs(hand) {                          // 只收触点：不清标定、不动离幕 z
  for (const pid of [hand.bodyPid, ...hand.pid]) {
    const t = grabs.get(pid);
    if (!t) continue;
    if (t.kind === 'body') endBodyDrag(pid); else releaseGrab(pid);
    grabs.delete(pid);
  }
}
function pinchStep(hand, pts, pw, now) {
  const d = Math.hypot(pts[LM.THUMB_TIP][0] - pts[LM.INDEX_TIP][0], pts[LM.THUMB_TIP][1] - pts[LM.INDEX_TIP][1]);
  const dt = Math.max(DT_MIN, Math.min(DT_MAX, hand.pinchLastMs ? (now - hand.pinchLastMs) / 1000 : 1 / 60));
  hand.pinchLastMs = now;
  const r = hand.fPinch.filter(d / pw, dt);
  if (r >= PINCH_EXIT) { hand.pinchArmed = true; hand.pinchFrom = null; }
  else if (r > PINCH_ENTER) hand.pinchFrom = null;
  if (r < PINCH_ENTER && hand.pinchArmed) {
    if (hand.pinchFrom === null) hand.pinchFrom = now;
    else if (now - hand.pinchFrom >= PINCH_MS) {
      hand.pinchFrom = null; hand.pinchArmed = false;
      if (!hand.pinned) {
        releaseGrabs(hand);
        hand.pinned = true;
        hand.note = '捏合空中松手：签子全放开，再捏住 0.4 秒抓回。';
      } else {
        hand.pinned = false;
        grabBody(hand, pts);
        for (let q = 0; q < 3; q++) if (hand.pieceIds[q]) grabOne(hand, q, hand.pieceIds[q], pts);
        hand.note = '捏合抓回：签子都回来了。';
      }
    }
  }
}

// —— 每只手每帧：标定 → 常驻绑定 → 驱动（v1 camStep / camCalibrate 的 2.0 版）——
function calibrate(hand, pts, layout, now) {
  const a = actorFor(hand, pts, layout, now);
  if (!a) return;
  hand.actorSlot = a.slot;
  hand.pieceIds = rolePieces(a.geoms);
  hand.calibPw = palmOf(pts).pw;                  // 张开定标的这一刻，掌宽就是「贴幕基准」
  hand.calibrated = true;
  hand.pinned = false; hand.pinchArmed = true; hand.pinchFrom = null; hand.fPinch = oneEuro();
  grabBody(hand, pts);
  for (let r = 0; r < 3; r++) if (hand.pieceIds[r]) grabOne(hand, r, hand.pieceIds[r], pts);
}
function stepHand(hand, pts, now, layout) {
  const { pw, pc } = palmOf(pts);
  if (!(pw > 0)) return;
  hand.open = tipsOpen(pts, pc, pw);
  hand.pts = pts;
  if (!hand.calibrated) {
    if (hand.open) {
      if (hand.openFrom === null) hand.openFrom = now;
      else if (now - hand.openFrom >= CALIB_MS) { calibrate(hand, pts, layout, now); return; }
    } else hand.openFrom = null;
    // 不需要任何前置手势：手在画面里稳稳待够 AUTO_CALIB_MS 就自动把三指对上三杆
    if (hand.calibrated) return;
    if (hand.seenFrom === null) hand.seenFrom = now;
    else if (now - hand.seenFrom >= AUTO_CALIB_MS) calibrate(hand, pts, layout, now);
    return;
  }
  hand.openFrom = null;
  if (!live) return;                                                  // 「停」＝不驱动，也不重认
  hand.note = '';
  if (hand.held) {                                                    // 刚从「暂时丢失」里回来：对表接着演，不重新抢也不跳
    reanchor(hand, pts);
    hand.held = false;
    hand.flash = `手回来了：接着演「${(stagedActors().find(a => a.slot === hand.actorSlot) || {}).name || '这一副'}」`;
    hand.flashMs = now;
  }
  pinchStep(hand, pts, pw, now);
  if (hand.pinned) return;                  // 空中松手期间：不补抓、不驱动，捏回来之前这只手说了算不算都行
  // PART 02 §1/§4：玩家在造影台改了绑定或挪了操纵点，plan 会整张重算——这一只手「三指认哪三根」必须跟着改口，
  // 不然改完还在驱动旧的那件。只换映射、不重跑标定；触点在本拍按把手现位置重落锚（与 switchBind 同一条路），不跳位。
  const own = layout.find(a => a.slot === hand.actorSlot);
  if (own) {
    const fresh = rolePieces(own.geoms);
    if (fresh.some((id, i) => id !== hand.pieceIds[i])) { releaseGrabs(hand); hand.pieceIds = fresh; }
  }
  // —— 手位即控制权：掌心压在另一副空闲皮影上方驻留 BIND_MS 就换绑（排他不抢别手的影）——
  const near = actorNear(pc, layout);
  const occupantRefused = !!(near && near.slot !== hand.actorSlot && occupantOf(near.slot, hand, now));
  if (near && near.slot !== hand.actorSlot && !occupantRefused) {
    if (hand.bindAlt === near.slot) {
      if (now - hand.bindAltMs >= BIND_MS) switchBind(hand, near, now);
      else return;                              // 换绑在途：这一拍不在旧槽补抓也不驱动，皮影先自由着
    } else { hand.bindAlt = near.slot; hand.bindAltMs = now; return; }
  } else {
    hand.bindAlt = null;
    // PART C §4：压到别人那副上方被拒，要让玩家看见「这一副不是你的」，而不是默默失灵
    if (occupantRefused) hand.note = `「${near.name}」已被另一只手占着：这只手只管自己那副。`;
  }
  grabBody(hand, pts);
  for (let r = 0; r < 3; r++) if (hand.pieceIds[r]) grabOne(hand, r, hand.pieceIds[r], pts);
  driveBody(hand, pts, now);
  for (let r = 0; r < 3; r++) driveOne(hand, r, pts, now);
  // 手掌推拉：往镜头推（掌宽变大）贴幕，往远离镜头拉（掌宽变小）离幕——只管这一副，另一只手不受影响
  if (hand.calibPw > 0) setFromGesture(hand.actorSlot - 1, zFromPalm(hand.calibPw, pw));
  if (hand.flash) {
    if (now - hand.flashMs <= 1200) hand.note = hand.flash;
    else hand.flash = null;
  }
}
// 丢失分两段（第三阶段口径）：
// LOST_MS 起进「保持姿态」——触点一个都不松，物理里这一节的 desired 就停在最后那一格，皮影冻住不动；
// 一直到 HOLD_MS 还没回来才真的松手交还给物理（另一只手的另一副完全不受影响）。
// 手回来时走 reanchor 对表，不重新认领也不跳位。
function idleHand(hand, now) {
  if (!hand.calibrated || hand.holding || now - hand.seenMs <= LOST_MS) return;
  if (!hand.held) {
    hand.held = true;
    hand.seenFrom = null;
    hand.note = '手暂时离开画面：皮影保持最后姿态，手回来接着演。';
  }
  if (now - hand.seenMs >= HOLD_MS) {
    hand.holding = true;
    dropHand(hand);
    hand.held = false;
    hand.note = '手离开了画面：已松手，皮影自己晃。';
    hand.openFrom = null;
  }
}
// 无死抓取：台下那根签不在了（换角 / 出台），抓着它的合成触点必须放掉
function guardDeadGrabs(layout) {
  const alive = new Set(layout.flatMap(a => a.rodPieceIds));
  for (const [pid, t] of [...grabs]) {
    if (t.kind === 'body') continue;              // 整副触点不认杆件：手离台那一支在下面按 slot 收
    if (!alive.has(t.pieceId)) { releaseGrab(pid); grabs.delete(pid); }
  }
  for (const hand of hands) {
    if (hand.calibrated && !layout.some(a => a.slot === hand.actorSlot)) {
      dropHand(hand);
      hand.calibrated = false; hand.holding = true;
    }
  }
}

// —— 一批关节点 → 路由到「这只手」再驱动。真实检测与探针注入共用这一个入口 ——
// handedness 口径：MediaPipe 吃的是未镜像原始帧，标签 'Right' 对应本人的左手、'Left' 对应本人的右手；
// 手槽按标签固定（左手→hands[0]、右手→hands[1]），出画/回画/遮挡/交叉都不换人。
// 标签缺失、置信不足、同标签撞车、或「位置明显更像另一只手」→ 这一拍宁可暂停驱动，也不许换人。
function labelOf(h) {
  const c = Array.isArray(h) ? h[0] : h;
  if (!c) return null;
  const name = c.categoryName || c.category_name || c.labelName || '';
  const score = Number(c.score);
  return { name: name === 'Right' || name === 'Left' ? name : '', score: Number.isFinite(score) ? score : 0 };
}
function slotWant(d) { return d.label === 'Right' ? 0 : d.label === 'Left' ? 1 : -1; }
function swapSuspect(d, hand, multi) {
  if (!multi) return false;                              // 同帧只有一只手在场：没有「另一只手」可换，无从可疑
  if (!hand.lastPalm) {                                  // 这一槽本拍没有自身位置记录
    for (const other of hands) {                         // 但检测明显贴在另一只手的最近位置上 → 标签说反了，可疑
      if (other === hand || !other.lastPalm || !other.calibrated) continue;
      if (Math.hypot(d.pc[0] - other.lastPalm[0], d.pc[1] - other.lastPalm[1]) < STEP_GUARD) return true;
    }
    return false;                                        // 谁都没有记录＝首次标定，信标签
  }
  const mine = Math.hypot(d.pc[0] - hand.lastPalm[0], d.pc[1] - hand.lastPalm[1]);
  for (const other of hands) {
    if (other === hand || !other.lastPalm || !other.calibrated) continue;
    const od = Math.hypot(d.pc[0] - other.lastPalm[0], d.pc[1] - other.lastPalm[1]);
    if (mine - od > SWAP_GUARD) return true;            // 这个位置更像另一只手（自己的记录更近）：标签不可信
  }
  return false;
}
function routeLabeled(dets) {
  const picks = new Map();
  const multi = dets.length >= 2;                                  // 只有双手同帧才谈得上「换人」
  const sure = dets.filter(d => d.label && d.score >= HS_CONF);
  const rest = dets.filter(d => !sure.includes(d));
  for (const d of [...sure].sort((a, b) => b.score - a.score)) {          // 同标签撞车：高置信的赢
    const hand = hands[slotWant(d)];
    if (!hand || picks.has(hand) || swapSuspect(d, hand, multi)) continue;
    picks.set(hand, d);
  }
  for (const d of [...rest].sort((a, b) => b.score - a.score)) {          // 无可靠标签：只许按位置继承上一拍的手
    let best = null, bd = STEP_GUARD;
    for (const hand of hands) {
      if (picks.has(hand) || !hand.lastPalm) continue;
      const dd = Math.hypot(d.pc[0] - hand.lastPalm[0], d.pc[1] - hand.lastPalm[1]);
      if (dd < bd) { bd = dd; best = hand; }
    }
    if (best) picks.set(best, d);
  }
  return picks;
}
// 模块5：没喂 handedness 标签时也必须按几何路由。
// 硬约束「不能按每帧检测数组顺序重新分配角色」——旧口径直接把 dets[i] 发给 hands[i]，
// 检测数组一旦换序（模型输出顺序不稳），两只手就当场换人。这里改成：
// 第一趟只认「上一拍掌心位置」的最近继承（STEP_GUARD 内、按距离全局配对），
// 第二趟留给完全没有任何位置记录的冷启动帧：同一片手按掌心 x 从左到右占槽，
// 于是打乱数组顺序得到的是同一份映射，而手交叉而过时谁也不会换主人。
function routePositional(dets) {
  const picks = new Map();
  const pairs = [];
  dets.forEach((d, di) => {
    for (const hand of hands) {
      if (!hand.lastPalm) continue;
      pairs.push({ di, hand, dd: Math.hypot(d.pc[0] - hand.lastPalm[0], d.pc[1] - hand.lastPalm[1]) });
    }
  });
  pairs.sort((a, b) => a.dd - b.dd);
  const takenDet = new Set();
  for (const p of pairs) {
    if (p.dd >= STEP_GUARD || takenDet.has(p.di) || picks.has(p.hand)) continue;
    picks.set(p.hand, dets[p.di]);
    takenDet.add(p.di);
  }
  const cold = dets.filter((_, i) => !takenDet.has(i)).sort((a, b) => a.pc[0] - b.pc[0]);
  for (const hand of hands) {
    if (picks.has(hand)) continue;
    const d = cold.shift();
    if (!d) break;
    picks.set(hand, d);
  }
  return picks;
}
// —— 模块3：手部区双显示（现实画面 / 数字骨架）——
// 只换「看什么」，不换数据源：同一个 <video>、同一路 srcObject、同一次识别、同一批触点、录制不中断。
// 默认 real＝现状逐字不变（实拍画面 + 金色指尖），digital 才遮像素、压深底色、开小窗。
const HAND_MODE_KEY = 'piying2.hand-mode';
let handMode = 'real';
// PART 01 §5：登台后中央区默认展示「数字骨架」而不是大范围实拍。
// 但这只是没选过的人的呈现默认值——一旦用户自己按过分段器就记住，回组装再登台绝不把他选的那档盖掉。
let handModeChosen = false;
export const getHandMode = () => handMode;
export const handModeWasChosen = () => handModeChosen;
export function setHandMode(m, persist = true) {
  handMode = m === 'digital' ? 'digital' : 'real';
  const v = byId('cam-view');
  if (v) v.dataset.handMode = handMode;
  const b = byId('hand-mode-toggle');
  if (b) {
    // 分段器（数字模式｜现实模式）：只翻 dataset，两段标签常驻。这里绝不能再写 textContent——那会把两个 .seg 抹掉。
    b.dataset.handMode = handMode;
    b.setAttribute('aria-pressed', String(handMode === 'digital'));
    b.title = handMode === 'digital'
      ? '数字模式：线性手部骨架（骨线、关节点、掌部骨架）与三枚指尖控制环；骨架配色在「设置」里选。'
      : '现实模式：摄像头实拍与三枚指尖控制环。';
  }
  // PART E §4：现实档这块看的是实拍，标题不能再写「数字操纵台」
  const cap = byId('deck-hand-cap');
  if (cap) cap.textContent = handMode === 'digital' ? '数字操纵台' : '实拍操纵台';
  if (persist) { handModeChosen = true; try { localStorage.setItem(HAND_MODE_KEY, handMode); } catch {} }
  pipFrame();
  syncCamFloat();   // PART E §6：这块浮窗两档都显示、位置尺寸一致，换档只换中央画法，不动窗的显隐
  return handMode;
}
// 骨架档的角落小窗仍给真画面：切换要靠它对照「手在哪」，画法是 object-fit:cover 的等比裁切 + 与 video 同向镜像
function pipFrame() {
  const cv = byId('cam-pip');
  if (!cv || !cv.getContext || handMode !== 'digital' || !pipOn) return;
  const cw = cv.clientWidth, ch = cv.clientHeight, vid = cam.video;
  if (!cw || !ch) return;
  const ctx = cv.getContext('2d');
  if (!cam.on || !vid || !vid.videoWidth) {                     // 关掉摄像头＝小窗也擦干净：不许留最后一帧真画面
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (cv.width && cv.height) ctx.clearRect(0, 0, cv.width, cv.height);
    return;
  }
  const dpr = window.devicePixelRatio || 1;
  const bw = Math.round(cw * dpr), bh = Math.round(ch * dpr);
  if (cv.width !== bw || cv.height !== bh) { cv.width = bw; cv.height = bh; }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cw, ch);
  const s = Math.max(cw / vid.videoWidth, ch / vid.videoHeight);
  const dw = vid.videoWidth * s, dh = vid.videoHeight * s;
  ctx.save();
  ctx.translate(cw, 0); ctx.scale(-1, 1);
  ctx.drawImage(vid, (dw - cw) / 2, (dh - ch) / 2, dw, dh, 0, 0, cw, ch);
  ctx.restore();
}

// —— PART 03 §6：数字档角落小窗可隐藏。藏的是那块 <canvas>，不是摄像头：
//     video 节点原位不动、srcObject 不换、识别循环照跑，所以藏掉小窗后手仍然绑着三根杆（X5 在证这件事）。
const PIP_KEY = 'piying2.cam-pip';
let pipOn = true;
export const isPipOn = () => pipOn;
function syncPipBtn() {
  const b = byId('cam-pip-toggle');
  if (!b) return;
  b.textContent = pipOn ? '小窗' : '藏小窗';
  b.setAttribute('aria-pressed', String(pipOn));
  b.title = pipOn ? '数字档角落里的实拍小窗：点一下收起来（摄像头继续开、识别继续跑）' : '把角落的实拍小窗放回来：只影响你看什么，不影响识别与操纵';
}
export function setPipOn(v, persist = true) {
  pipOn = !!v;
  const view = byId('cam-view');
  if (view) view.classList.toggle('pip-hidden', !pipOn);
  syncPipBtn();
  if (persist) { try { localStorage.setItem(PIP_KEY, pipOn ? '1' : '0'); } catch {} }
  pipFrame();
  return pipOn;
}

// —— 手部叠加层：canvas 盖在 .camstage 的 video 上，零外部库 ——
// 坐标要复现 video 的 object-fit:cover（等比放大取大者、超出裁剪）与 scaleX(-1) 镜像：
// MediaPipe 关键点是在未镜像的原始帧上算的，所以屏幕 x = ox + (1−nx)·vw·s。
// —— PART 03 §3：数字档的手部特写取景（只动显示，绝不动操纵输入）——
// 物理读的是原始关键点，这里的 k/锚点只活在 canvas 的变换里：放大多少倍都不会让杆多转一度（X2 断言在证这件事）。
// 显示变换（PART F §2/§3）：**锚点跟着掌心走，不跟着手指的瞬时轮廓走**——抬一根指头就把整框重取景，
// 等于把「手指动 → 环动」这件反馈自己吃掉（P3 就是按金黄环在屏上真走了多远判的）。
// 倍率仍由「21 点整只手都在框内」这条硬约束封顶：锚点不在手心时靠边那侧会先撞框，所以 cap 按锚点现位置现算，
// 缓动途中也不许切到手。识别与舞台输入照旧读原始关键点，这一层只活在 canvas 的变换里。
const FIT_M = 14, FIT_MIN = .5, FIT_MAX = 2.4, FIT_FOLLOW = .55;
const PALM_PTS = [0, 5, 9, 13, 17];
const fit = { k: 1, cx: 0, cy: 0, tx: 0, ty: 0, m: 1 };
function bboxOf(pts) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const p of pts) {
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    if (p[0] < x1) x1 = p[0]; if (p[0] > x2) x2 = p[0];
    if (p[1] < y1) y1 = p[1]; if (p[1] > y2) y2 = p[1];
  }
  return Number.isFinite(x1) ? { x1, y1, x2, y2 } : null;
}
// 锚点定在 c 时，整只手仍留在安全边距内的最大倍率
function capFit(b, c, cw, ch) {
  const M = inDeck() ? 22 : FIT_M;
  let k = Math.min((cw - 2 * M) / Math.max(36, b.x2 - b.x1), (ch - 2 * M) / Math.max(36, b.y2 - b.y1));
  if (b.x1 < c[0]) k = Math.min(k, (c[0] - M) / (c[0] - b.x1));
  if (b.x2 > c[0]) k = Math.min(k, (cw - M - c[0]) / (b.x2 - c[0]));
  if (b.y1 < c[1]) k = Math.min(k, (c[1] - M) / (c[1] - b.y1));
  if (b.y2 > c[1]) k = Math.min(k, (ch - M - c[1]) / (b.y2 - c[1]));
  return Math.min(inDeck() ? 5.4 : FIT_MAX, Math.max(FIT_MIN, k));
}
function stepFit(pts, cw, ch) {
  if (!pts.length) { Object.assign(fit, { k: 1, cx: 0, cy: 0, tx: 0, ty: 0, m: 1 }); return; }
  if (!fit.cx || !fit.cy) { fit.cx = cw / 2; fit.cy = ch / 2; }
  const b = bboxOf(pts);
  if (!b) return;
  let ax = 0, ay = 0, an = 0;
  for (let i = 0; i < pts.length; i++) if (PALM_PTS.includes(i % 21)) { ax += pts[i][0]; ay += pts[i][1]; an++; }
  const anchor = an ? [ax / an, ay / an] : [(b.x1 + b.x2) / 2, (b.y1 + b.y2) / 2];
  const follow = inDeck() ? .62 : FIT_FOLLOW;      // 留一半位移原样画在框里：自动居中不许吃掉「整手平移」这件反馈
  const cT = [cw / 2 + (anchor[0] - cw / 2) * follow, ch / 2 + (anchor[1] - ch / 2) * follow];
  const kT = capFit(b, cT, cw, ch);
  fit.k += Math.abs(kT - fit.k) > .015 ? (kT - fit.k) * .12 : (kT - fit.k) * .03;   // 死区 + 缓动：手抖 ±几像素时不是一格一抖
  fit.cx += (cT[0] - fit.cx) * .1; fit.cy += (cT[1] - fit.cy) * .1;
  const capNow = capFit(b, [fit.cx, fit.cy], cw, ch);
  if (fit.k > capNow) fit.k = capNow;
  fit.tx = fit.cx * (1 - fit.k); fit.ty = fit.cy * (1 - fit.k);
  // §3 的屏上尺子：一只手自己在「取景前」走 1 个像素，画面上真正走 follow + k(1−follow) 个。
  // 自动取景会跟着手挪（follow<1），倍率又随手在画面里的大小连拍变化（实测中央 k≈0.97、靠边 k 掉到 0.58，
  // 手心占满取景框时冲到 1.545）——只乘 k 会让皮影比屏上的手多走 28%，靠边时反而少走、停在幕布边之前。
  fit.m = follow + fit.k * (1 - follow);
}
export const handFit = () => ({ ...fit });

function overlayFrame(picks, now) {
  const cv = byId('cam-skeleton');
  if (!cv || !cv.getContext) return;
  const ctx = cv.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const cw = cv.clientWidth, ch = cv.clientHeight;
  for (const h of hands) { h.dispX = null; h.dispY = null; h.camX = null; h.camY = null; }   // PART I §3：这一拍没画到手＝没有屏幕参照
  if (!cw || !ch) {                                  // 收起/隐藏时量不到尺寸：把位图擦干净，别把最后一帧骨架留在里面（坞上写着「关掉后连关节点数字也不留」）
    if (cv.width && cv.height) ctx.clearRect(0, 0, cv.width, cv.height);
    xregion.sync([]);
    return;
  }
  const bw = Math.round(cw * dpr), bh = Math.round(ch * dpr);
  if (cv.width !== bw || cv.height !== bh) { cv.width = bw; cv.height = bh; }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cw, ch);                                   // 每拍先擦：全手超时＝这里清成空白
  const vw = cam.video && cam.video.videoWidth ? cam.video.videoWidth : 1280;
  const vh = cam.video && cam.video.videoHeight ? cam.video.videoHeight : 720;
  const dig = handMode === 'digital';
  // PART 01 §5：数字档也按 contain 落位。旧版数字档用 cover（取大者）＝把 16:9 的画面横向铺满那块横长条，
  // 上下必然裁掉一截：手在摄像头里明明完整，操作台里却只剩半只手，手再往下走整只手直接出框（用户实测）。
  // 改成等比完整落位后，取景变换之前一个像素都不会被裁，特写放大仍由 handFit 的 k 负责（够大就放大，不够就收着）。
  const fitVideo = inDeck() ? Math.min : Math.max;
  const s = fitVideo(cw / vw, ch / vh);
  const ox = (cw - vw * s) / 2, oy = (ch - vh * s) / 2;
  const P = p => [ox + (1 - p.x) * vw * s, oy + p.y * vh * s];
  const drawn = [];
  for (const hand of hands) {
    const d = picks.get(hand);
    const raw = d?.raw?.slice(0, 21);
    if (raw?.length === 21 && raw.every(p => Number.isFinite(p?.x) && Number.isFinite(p?.y))) {
      drawn.push({ hand, pts: raw.map(P) });
    }
  }
  if (dig) stepFit(drawn.flatMap(it => it.pts), cw, ch);
  const radius = Math.min(13, Math.max(6, ch * .042));
  const rect = cv.getBoundingClientRect();
  const visibleTips = [];
  for (const { hand, pts } of drawn) {
    const points = dig ? pts.map(([x, y]) => [x * fit.k + fit.tx, y * fit.k + fit.ty]) : pts;
    hand.camX = palmOf(pts).pc[0];                             // §3：取景变换前的同一列——只随这只手自己动
    hand.camY = palmOf(pts).pc[1];                             // PART 01 §1：同一行——垂直也用这把屏幕尺
    hand.dispX = rect.left + palmOf(points).pc[0];             // §3：这一拍掌心落在屏幕上的哪一列（含 cover 取景与自动放大）
    hand.dispY = rect.top + palmOf(points).pc[1];              // PART 01 §1：同一口径的那一行，垂直跟手要拿它当「屏上真走了多远」
    if (dig) drawDigital(ctx, points, hand.calibrated);
    const tips = ROLE_LM.map(i => points[i]);
    const energy = tipEnergy(hand, tips, now);
    const roles = tips.map(([x, y], i) => {
      const bound = Boolean(live && hand.calibrated && hand.pieceIds[i] && grabs.has(hand.pid[i]));
      const rad = radius + energy[i] * 1.2;
      drawControlRing(ctx, x, y, rad, i, bound, !dig, energy[i]);
      return {
        side: ['main', 'left', 'right'][i], x: rect.left + x, y: rect.top + y, radius: rad,
        inView: x >= 0 && x <= cw && y >= 0 && y <= ch,
        pieceId: hand.pieceIds[i], bound, held: Boolean(hand.held), energy: energy[i],
      };
    });
    if (!hand.calibrated) calibRing(ctx, points, hand, now);      // §4：没绑上之前掌心那枚小进度环，绑好即消失
    visibleTips.push({ slot: hand.actorSlot, roles });
  }
  xregion.sync(visibleTips);
  pipFrame();                                                   // 骨架档的小窗跟着这一拍一起刷新（实拍档直接早退，一像素不画）
}
// PART I §1 定稿：数字手＝「简洁、骨感、几何化的线性手部骨架」。半透明掌面、锥形指身外壳、面状填充、
// 机械手指结构全部取消，只留实时 21 关键点驱动的骨线（腕→四指根＋掌横连线＋五指各三节）、关节点、
// 以及压在指尖上的三枚控制环（drawControlRing）。
// PART I §2：骨架线/关节点的颜色由用户在「设置」里选，四档默认暖金；三枚功能色（ROD_TIP）与杆线一律不跟着变。
const DIG_CHAINS = [[0, 1, 2, 3, 4], [0, 5, 6, 7, 8], [0, 9, 10, 11, 12], [0, 13, 14, 15, 16], [0, 17, 18, 19, 20]];
const DIG_KNUCKLE = [1, 5, 9, 13, 17];                       // 掌横连线：掌部骨架的「一根根掌骨」读法就靠它
const ROD_TIP = ['#e2513b', '#259c8a', '#f4c456'];
const SKEL_KEY = 'piying2.skel-color';
export const SKEL_COLORS = [
  { id: 'gold', name: '暖金', hex: '#ffe9c5', hint: '默认 · 与皮影暖白同调' },
  { id: 'cyan', name: '荧光蓝', hex: '#59dfff', hint: '冷光，压得住深底' },
  { id: 'green', name: '荧光绿', hex: '#9aff65', hint: '高对比，看得清指节' },
  { id: 'pink', name: '荧光粉', hex: '#ff79cd', hint: '暖亮，与红杆区分得开' },
];
let skelId = 'gold';
export const getSkelId = () => skelId;
export const getSkelColor = () => (SKEL_COLORS.find(c => c.id === skelId) || SKEL_COLORS[0]).hex;
export function setSkelColor(id, persist = true) {
  if (!SKEL_COLORS.some(c => c.id === id)) return skelId;
  skelId = id;
  if (persist) { try { localStorage.setItem(SKEL_KEY, id); } catch {} }
  syncSkelDots();
  return skelId;
}
function syncSkelDots() {
  for (const b of document.querySelectorAll('#skel-palette .skel-dot')) {
    const on = b.dataset.skel === skelId;
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', String(on));
  }
}

function tipEnergy(hand, tips, now) {
  const e = hand.tipE || (hand.tipE = [0, 0, 0]);
  const prev = hand.tipPrev;
  const next = tips.map(p => [p[0], p[1]]);
  next.ms = now;
  hand.tipPrev = next;
  if (!prev || prev.length !== next.length) return e;
  const dt = Math.max(4, now - (prev.ms || now));
  for (let r = 0; r < 3; r++) {
    const v = Math.min(1, Math.hypot(next[r][0] - prev[r][0], next[r][1] - prev[r][1]) * (16.7 / dt) / 13);
    e[r] = Math.max(e[r] * .84, v);
  }
  return e;
}

function drawControlRing(ctx, x, y, radius, index, bound, real, energy = 0) {
  const color = live ? ROD_TIP[index] : '#aaa193';
  ctx.save();
  ctx.globalAlpha = bound ? 1 : .63;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = real ? 2.4 : 2;
  ctx.strokeStyle = '#fff4df';
  ctx.stroke();
  // §2 实时反馈：这一拍指尖真的在走 → 环外甩出一枚细「余温」环，静止拍一点不剩。
  // 刻意用高对比的细环而不是大范围模糊光晕：PART F §2 要轻微数字光效、明确排除强烈霓虹，
  // PART I §1 又把指身外壳撤成细骨线之后，环是画面上最重的一颗，靠"有没有这圈"而不是"糊多大一片"表达随动。
  // 只在数字档画：PART F §5 要求现实档保持"真实画面 + 三枚节点"，H5-b 也按"叠层上除环之外零墨"判；
  // 现实档的随动反馈由跨区域杆线的亮度/粗细承担（xregion 里两档共用同一份 energy）。
  if (bound && !real && energy > .02) {
    ctx.globalAlpha = Math.min(.9, .72 + energy);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.8 + energy * 2.4;
    ctx.beginPath();
    ctx.arc(x, y, radius + 4 + energy * 14, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

// §4 自动标定的简洁反馈：掌心一枚小圆环，从 0 走到满圈＝这一只手还要稳多久才上杆；绑好即消失。
// 张开那条 1.5s 的快捷对表也在同一枚环上读（取两路进度里更靠前的一路），不写任何文字与数字。
function calibRing(ctx, pts, hand, now) {
  const open = hand.openFrom !== null && hand.openFrom !== undefined;
  const seen = hand.seenFrom !== null && hand.seenFrom !== undefined;
  if (!open && !seen) return;
  const prog = Math.max(open ? Math.min(1, (now - hand.openFrom) / CALIB_MS) : 0,
    seen ? Math.min(1, (now - hand.seenFrom) / AUTO_CALIB_MS) : 0);
  if (!(prog > 0)) return;
  const c = PALM_PTS.map(i => pts[i]);
  const cx = c.reduce((s, p) => s + p[0], 0) / c.length, cy = c.reduce((s, p) => s + p[1], 0) / c.length;
  const r = Math.max(9, Math.hypot(pts[5][0] - pts[17][0], pts[5][1] - pts[17][1]) * .16);
  ctx.save();
  ctx.lineCap = 'round';
  ctx.globalAlpha = .26; ctx.strokeStyle = 'rgba(232, 182, 76, .9)'; ctx.lineWidth = 2.4;   // 轨道用同一支金的淡版：现实档叠层上除杆色之外不留第二种色族
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
  ctx.globalAlpha = .92; ctx.strokeStyle = '#e8b64c'; ctx.lineWidth = 2.8;
  ctx.beginPath(); ctx.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * prog); ctx.stroke();
  ctx.restore();
}

function drawDigital(ctx, points, calibrated) {
  const col = getSkelColor();
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const chain = indices => {
    ctx.moveTo(...points[indices[0]]);
    for (const i of indices.slice(1)) ctx.lineTo(...points[i]);
  };
  // 一条路径 stroke 两遍：先宽而淡的同色描边当「轻微发光」，再上实色芯线。
  // 刻意不用 shadowBlur / 滤镜：PART I §2 要轻微发光但明确排除过度模糊的霓虹光晕，而且模糊正是上一轮卡顿的主因。
  ctx.beginPath();
  for (const finger of DIG_CHAINS) chain(finger);
  chain(DIG_KNUCKLE);
  ctx.globalAlpha = (calibrated ? 1 : .68) * .17;
  ctx.strokeStyle = col;
  ctx.lineWidth = 8;
  ctx.stroke();
  // ① 骨线：腕→五根指根（掌骨扇）＋掌横连线＋五指各三节，全部落在本帧 21 关键点上
  ctx.globalAlpha = calibrated ? 1 : .68;
  ctx.lineWidth = 2.6;
  ctx.stroke();
  // ② 关节点：腕给一颗大的当「整副平移」的落点参照；三枚指尖由控制环占位，不再叠点
  ctx.fillStyle = col;
  for (let i = 0; i < points.length; i++) {
    if (ROLE_LM.includes(i)) continue;
    ctx.beginPath();
    ctx.arc(...points[i], i === 0 ? 4 : 3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function applyLandmarks(list, now, handed) {
  const layout = stageLayout();
  guardDeadGrabs(layout);
  if (!isStageActive()) { for (const h of hands) dropHand(h); overlayFrame(new Map(), now); xregion.sync([]); return; }
  cam.labeled = Array.isArray(handed) && handed.length > 0;
  const dets = [];
  const n = list ? Math.min(list.length, MAX_HANDS) : 0;
  for (let i = 0; i < n; i++) {
    const lms = list[i];
    if (!lms || lms.length < 21) continue;
    const pts = toPoints(lms);
    const lab = cam.labeled ? labelOf(handed[i]) : null;
    dets.push({ pts, raw: lms, pc: palmOf(pts).pc, label: lab && lab.name, score: lab ? lab.score : 0 });
  }
  let picks;
  if (cam.labeled) picks = routeLabeled(dets);
  else picks = routePositional(dets);                                   // 模块5：无标签＝纯按位置连续性，绝不再按数组序号发手
  for (const hand of hands) {
    const d = picks.get(hand);
    if (cam.labeled) hand.paused = !d && dets.length > 0;
    if (!d) continue;
    hand.seenMs = now;
    hand.holding = false;
    hand.lastPalm = d.pc;
    stepHand(hand, d.pts, now, layout);
  }
  for (const hand of hands) if (hand.seenMs !== now) idleHand(hand, now);
  cam.detected = dets.length;
  overlayFrame(picks, now);
  readout();
}

// 探针注入点（非用户功能）：绕过摄像头与 MediaPipe，直接把「归一化关节点数组的数组」喂进上面同一条路。
// 第三参 handedness 与 MediaPipe 的 res.handedness 同形（每只检测一个 Category 数组）；不传＝按旧序号路由。
export function injectLandmarks(list, now = performance.now(), handed) { applyLandmarks(list, now, handed); }

// 探针入口：mapNorm 的逆——把「舞台坐标」换算回注入用的未镜像归一化手位。
// 假手要压在哪一副上方，只能按这一路换算来摆；按 1920×1080 硬算会在 letterbox 口径不同时偏到隔壁那副去。
export function normOfStage(x, y) {
  const { x0, y0, w: W, h: H } = viewBox();
  const vw = cam.video && cam.video.videoWidth ? cam.video.videoWidth : 1280;
  const vh = cam.video && cam.video.videoHeight ? cam.video.videoHeight : 720;
  const s = Math.min(W / vw, H / vh);
  return [1 - (x - (x0 + (W - vw * s) / 2)) / (vw * s), (y - (y0 + (H - vh * s) / 2)) / (vh * s)];
}

// 探针入口：拿一路"检测结果"顶掉本地模型，其余（视频、tick、applyLandmarks、绘制）全走真码路。
// PART D 的两档对比截图要用：现实档必须背景是真视频，否则那三枚环对不对得起"干净"两个字看不出来。
export function stubLandmarker(fn) { cam.landmarker = { detectForVideo: () => fn() }; cam.stubbed = true; }

// —— 检测循环 ——
function detectOnce() {
  const v = cam.video;
  if (!cam.on || !v || v.readyState < 2 || !cam.landmarker) return false;
  const t0 = performance.now();
  const ts = Math.max(t0, cam.lastTs + 1);                     // MediaPipe 要求时间戳严格递增
  cam.lastTs = ts;
  try {
    const res = cam.landmarker.detectForVideo(v, ts);
    cam.fpsMs = performance.now() - t0;
    applyLandmarks(res && res.landmarks, ts, res && res.handedness);
    return true;
  } catch (err) {
    cam.error = `检测中断：${err && err.message ? err.message : err}`;
    dock('err', cam.error);
    return false;
  }
}
function tick() {
  if (!cam.on) return;
  cam.raf = requestAnimationFrame(tick);
  detectOnce();
}

// —— 出口拦截：MediaPipe SDK 自带一段把运行统计 POST 到 odml.pa.googleapis.com 的上报，官方没有关掉它的开关。
// 她这条是硬要求：运行时一个外网请求都不发。所以在载入 SDK 之前先把 fetch 包一层，同源照放。
let fetchOff = null;
function blockEgress() {
  if (fetchOff) return;
  const orig = window.fetch;
  window.fetch = (input, init) => {
    let url = null;
    try { url = typeof input === 'string' ? input : (input && input.url) || String(input); } catch { url = ''; }
    let abs = null;
    try { abs = new URL(url, location.href); } catch { abs = null; }
    const external = abs && (abs.protocol === 'http:' || abs.protocol === 'https:') && abs.origin !== location.origin;
    if (external) return Promise.reject(new Error(`已拦下外网请求：${abs.href}（本程序全本地离线运行）`));
    return orig.call(window, input, init);
  };
  fetchOff = () => { window.fetch = orig; fetchOff = null; };
}

async function ensureModel() {
  if (cam.landmarker) return;
  blockEgress();
  let mod;
  try {
    mod = await import('./assets/mediapipe/vision_bundle.mjs');   // 全部走本地 assets/：运行时不发外网请求
  } catch {
    throw new Error('找不到同旁的 assets/ 目录：请确认 assets/mediapipe/vision_bundle.mjs 在这份文件旁边。');
  }
  cam.mod = mod;
  cam.files = await mod.FilesetResolver.forVisionTasks(ASSET.wasm);
  const opt = delegate => ({
    baseOptions: { delegate, modelAssetPath: ASSET.model },
    runningMode: 'VIDEO', numHands: MAX_HANDS,
    minHandDetectionConfidence: 0.5, minTrackingConfidence: 0.5,
  });
  try {
    cam.landmarker = await mod.HandLandmarker.createFromOptions(cam.files, opt('GPU'));
    cam.delegate = 'GPU'; cam.error = '';
  } catch {
    try {
      cam.landmarker = await mod.HandLandmarker.createFromOptions(cam.files, opt('CPU'));   // GPU 起不来自动退 CPU
      cam.delegate = 'CPU'; cam.error = '';
      setStatus('GPU 加速不可用，已自动改用 CPU 检测手势。');
    } catch {
      throw new Error('本地模型跑不起来：请确认 assets/mediapipe/wasm 与 assets/models/hand_landmarker.task 都在这份文件旁边。');
    }
  }
}

function guard() {
  const local = location.protocol === 'http:' || location.protocol === 'https:';
  if (local && window.isSecureContext && navigator.mediaDevices && navigator.mediaDevices.getUserMedia) return true;
  return false;
}

async function activate(stream) {
  cam.stream = stream;
  cam.video.srcObject = stream;
  await cam.video.play();
  hands = [0, 1].map(newHand);
  cam.on = true;                                              // 状态先落地：下面 dock() 里那次 syncCamFloat 要知道摄像头真的开着
  viewCollapse(false);                                          // 每次真开起来都展开预览
  dock('live');
  cam.raf = requestAnimationFrame(tick);
  setStatus('摄像头已开：举起一只手，稳住约 1.2 秒自动上杆。');
}

// PART C §1：摄像头只属于「演影阶段」。造影／留影档里既没有入口（显示层已收），这里再挡一道：
// 任何路径（探针、旧快捷键、外部调用）想在别的阶段起流都起不来，也就不会出现「离开演影还在吃画面」的残留状态。
function inPlayPhase() {
  const b = document.body.classList;
  return b.contains('deck-on') && !b.contains('capture-open');
}

export async function start() {
  if (cam.on || cam.busy) return;
  if (!inPlayPhase()) {
    setStatus('摄像头只在演影阶段启用：先点顶部「演影」登台，再回到左上角那枚「启动摄像头」。');
    dock(cam.error ? 'err' : 'off');
    return;
  }
  cam.busy = true;
  dock('busy', '正在读本地模型、向浏览器要摄像头权限…');
  if (!guard()) {
    cam.busy = false;
    dock('err', `本页面需通过 HTTPS 或 localhost 访问才能使用摄像头，当前地址：${location.origin}。`);
    return;
  }
  try {
    await ensureModel();
    await activate(await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' }, audio: false,
    }));
  } catch (err) {
    const reason = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')
      ? '摄像头权限被拒：手势用不了，鼠标照常演皮影。想用手势请在浏览器地址栏把摄像头权限改成「允许」后刷新。'
      : `摄像头没起来：${err && err.message ? err.message : err}`;
    cam.error = reason;
    stopStream();
    dock('err', reason);
    setStatus(reason);
  } finally {
    cam.busy = false;
    dock(cam.on ? 'live' : cam.error ? 'err' : 'off');   // 合一按钮：文本与可用性只由 dock 这一处状态口径决定
  }
}

export function stop() {
  if (!cam.on && !cam.stream) { dock('off'); return; }
  cam.on = false;
  cancelAnimationFrame(cam.raf);
  for (const h of hands) dropHand(h);
  hands = [0, 1].map(newHand);
  stopStream();
  cam.video.srcObject = null;
  overlayFrame(new Map(), performance.now());                    // 关掉即清空叠加层：不留上一帧的骨架
  xregion.sync([]);                                                 // 跨区域杆线一起撤：没有识别数据可连，就不许留一条旧线在屏上
  dock('off', '摄像头已关，画面不再读取。想再用手势控制，点上面的「启动摄像头」重新开。');
  setStatus('摄像头已关：签子交回给鼠标或物理，皮影自己晃。');
  readout();   // §6 同一条口径：关掉之后那行读数不许还停在「摄像头运行中」——主循环一停就再没人刷它了
}
function stopStream() { for (const t of (cam.stream ? cam.stream.getTracks() : [])) t.stop(); cam.stream = null; }

// 模块4：坞里那枚按钮和操作台里那枚次级入口共用同一个开合口——谁点都是同一次 start/stop，不存在两套状态。
export function toggleCamera() {
  if (cam.busy) return cam.on;
  if (cam.on) stop(); else void start();
  return cam.on;
}
export const cameraOn = () => cam.on;

// 手势跟随开关（v1 的「停 / 跟随」）：停 = 抬手，那一节带着手里那股角速度交还给定步长物理
export function setLive(on) {
  live = !!on;
  if (!live) for (const h of hands) dropHand(h);
  const b = byId('cam-dock-live');
  if (b) {
    b.textContent = live ? '停' : '跟随';
    b.setAttribute('aria-pressed', String(live));
  }
  readout();
  syncCamFloat();                                               // 浮窗角标那句「识别中／已暂停」跟着同一个开关走
}

// #23 一键换人：只把两只手从旧皮影上松开（同「停」的手部动作），摄像头与跟随开关都不动
export function releaseHands() {
  for (const h of hands) dropHand(h);
  readout();
}

// —— 灵敏度 gain：手到签子的位移放大倍数（driveOne 一直吃这个变量，#21 补上界面入口）——
// 值域 50~200（=0.5×~2.0×，步长 10）；改动即时生效并写 localStorage('cam-gain')，刷新后恢复。
const GAIN_KEY = 'cam-gain';
function applyGain(pct, persist = true) {
  const v = Math.max(50, Math.min(200, Math.round(Number(pct) || 100)));
  gain = v / 100;
  const s = byId('ctrl-camgain'), o = byId('camgain-out');
  if (s && Number(s.value) !== v) s.value = String(v);
  if (o) o.textContent = gain.toFixed(2) + '×';
  if (persist) { try { localStorage.setItem(GAIN_KEY, String(v)); } catch {} }
  readout();
  return gain;
}
// —— #28 映射读数：这只手的这个指尖，此刻正压在哪一副的哪一根杆上 ——
// 只读物理层的 liveRodGeom/stagedActors 与本模块的 grabs，不产生任何驱动；画线画字都交给 hud.js。
// 杆的身份来自 buildPlan 固定签下的 main/left/right；运动中把手交叉也不会换主人。
function rodCentroid(a, byId) {
  const gs = a.rodPieceIds.map(id => byId.get(id)).filter(Boolean);
  if (!gs.length) return null;
  return [gs.reduce((s, g) => s + g.x1, 0) / gs.length, gs.reduce((s, g) => s + g.y1, 0) / gs.length];
}
export function bindings() {
  const byId = new Map(liveRodGeom().map(g => [g.pieceId, g]));
  const actors = stagedActors();
  // 只报物理层真攥着的那些触点：出台/换角会把触点抹掉，本模块的账可能还是旧的——
  // 提示层宁可少画一笔，也不画一条「看着连着、其实皮子根本没被抓住」的线。
  const held = new Set(grabsInfo().map(g => g.pid));
  const labelOf = new Map();
  for (const a of actors) for (const r of a.rodKinds) {
    labelOf.set(r.id, r.side === 'main' ? '撑'
      : r.side === 'left' ? '袖签·左'
        : r.side === 'right' ? '袖签·右' : '袖签');
  }
  const names = cam.labeled ? ['左手', '右手'] : ['手1', '手2'];
  return hands.map((h, hi) => {
    const a = actors.find(v => v.slot === h.actorSlot);
    if (!h.calibrated || !a) return null;
    const items = [];
    const body = grabs.get(h.bodyPid);
    if (body && body.tx !== undefined) {
      const c = rodCentroid(a, byId);
      if (c) items.push({ finger: '掌心', kind: 'body', label: '掌心平移', from: [body.tx, body.ty], to: c });
    }
    for (let r = 0; r < 3; r++) {
      const t = grabs.get(h.pid[r]);
      if (!t || t.tx === undefined) continue;
      const g = byId.get(t.pieceId);
      if (!g) continue;
      items.push({ finger: ROLE_NAME[r], kind: 'rod', pieceId: t.pieceId, label: labelOf.get(t.pieceId) || '杆', from: [t.tx, t.ty], to: [g.x2, g.y2] });
    }
    return { hand: hi, handName: names[hi], slot: a.slot, actorName: a.name, live, pinned: h.pinned, items };
  }).filter(Boolean);
}

export const gestureState = () => ({  on: cam.on, busy: cam.busy, delegate: cam.delegate, error: cam.error,
  live, gain, detected: cam.detected, fpsMs: cam.fpsMs, labeled: cam.labeled,
  grabs: [...grabs.values()].map(t => ({ pid: t.pid, kind: t.kind, pieceId: t.pieceId })),
  hands: hands.map(h => ({
    h, pid: h.pid, bodyPid: h.bodyPid, calibrated: h.calibrated, holding: h.holding, open: h.open,
    openFrom: h.openFrom,
    actorSlot: h.actorSlot, pieceIds: h.pieceIds, note: h.note,
    pinned: h.pinned, mainPiece: h.pieceIds[0], mainGrab: grabs.has(h.pid[0]),
    paused: h.paused, lastPalm: h.lastPalm, bindAlt: h.bindAlt, held: h.held, seenFrom: h.seenFrom, dispX: h.dispX, dispY: h.dispY, camX: h.camX, camY: h.camY,
  })),
});

// —— 界面：右下角那块常驻不藏，没开也看得见，开没开、为什么没开一眼分明（markup 在 index.html）——
function byId(id) { return document.getElementById(id); }
// 提示只写坞里那一行：#status 是整条状态栏（登台按钮、录制按钮都在里面），动它的 textContent 会把它们全抹掉
function setStatus(msg) { const el = byId('cam-note'); if (el) el.textContent = msg; }
function dock(mode, text) {
  const v = byId('cam-view');
  if (!v) return;
  v.classList.toggle('live', mode === 'live');
  v.classList.toggle('err', mode === 'err');
  document.body.classList.toggle('cam-live', mode === 'live');   // §6 左上那颗状态灯：跟着同一次开合走，不留两套口径
  const s = byId('cam-state');
  if (s) { s.textContent = mode === 'live' ? '已开 · 实时' : mode === 'err' ? '没起来' : mode === 'busy' ? '启动中…' : '未开'; s.dataset.live = String(mode === 'live'); }
  if (text) { const off = byId('cam-off-text'); if (off) off.textContent = text; }
  // PART 01 §6：开与关只剩这一枚。演影时它被挪进右栏「演出控制」的槽位里（id 不变），组装台放回坞标题栏，
  // 两条路读的是同一个 mode、走的是同一次 start()/stop()，不会出现「一个说已开、一个说未开」的错拍。
  const label = mode === 'live' ? '关闭摄像头' : mode === 'err' ? '重试启动' : mode === 'busy' ? '启动中…' : '启动摄像头';
  const start = byId('cam-dock-start');
  if (start) {
    start.textContent = label;
    start.title = mode === 'live'
      ? '关掉摄像头：画面不再读取，皮子交还给鼠标或物理'
      : '打开摄像头：本地模型识别你的手来演皮影，画面只在你这台电脑上';
    start.disabled = mode === 'busy';
  }
  recognizeLine();
  syncCamFloat();                                               // §5 那块浮窗与开合同源，别在四处各写一次显隐条件
}
function viewCollapse(on) {                                        // 收起只藏画面，摄像头照采、手势照用——它不是「关掉摄像头」
  const v = byId('cam-view');
  if (v) v.classList.toggle('collapsed', on);
  const t = byId('cam-view-toggle');
  if (t) t.textContent = on ? '展开' : '收起';
  if (on) xregion.sync([]);                                   // 画面收起＝连线也撤掉：指尖都不在屏上了，不许留一条悬空的线
}
// PART B §6：左上只要一句识别状态，不是每帧的技术账。判定口径与 readout 同源（hands 那两格的活跃度），
// 用 seenMs 的新鲜度而不是 cam.detected——后者是「这一帧检出几只」，静止的手会被抖成 0，状态词会闪。
function recognizeLine() {
  const el = byId('cam-recognize');
  if (!el) return;
  if (!cam.on) {
    // §6：开合失败要说「没起来」，不能一边红着一边写「未开启」——那是两套口径。
    el.textContent = cam.busy ? '正在启动摄像头…' : cam.error ? '摄像头没起来：检查权限或设备' : '摄像头未开启';
    el.dataset.count = '0'; return;
  }
  // 「现在」取这批读数里最新的那一次：注入探针走的是合成时钟，直接拿 performance.now() 比会把刚绑上的手说成没识别到。
  const now = Math.max(performance.now(), ...hands.map(h => h.seenMs || 0));
  const n = hands.filter(h => h.seenMs && now - h.seenMs <= LOST_MS * 3).length;
  el.textContent = n === 0 ? '正在识别：把手举进画面' : n === 1 ? '已识别一只手' : '已识别两只手';
  el.dataset.count = String(n);
}
function readout() {
  recognizeLine();
  const el = byId('cam-readout');
  if (!el) return;
  // 探针注入（injectLandmarks）不开摄像头也走这条码路：只要喂过手就照常读数
  if (!cam.on && !hands.some(h => h.seenMs)) { el.textContent = '未开：鼠标演皮影照常用。'; return; }
  const bits = hands.map(h => {
    const nm = cam.labeled ? (h.h === 0 ? '左手' : '右手') : `手${h.h + 1}`;   // handedness 口径：标签 Right=本人左手→hands[0]
    if (!h.calibrated) {
      if (h.note) return `${nm} ${h.note}`;
      if (h.openFrom !== null) return `${nm} 张开对表 ${(Math.min(CALIB_MS, performance.now() - h.openFrom) / 1000).toFixed(1)}s`;
      return h.seenFrom !== null
        ? `${nm} 手已看见，稳住 ${(Math.min(AUTO_CALIB_MS, performance.now() - h.seenFrom) / 1000).toFixed(1)}s 自动上杆`
        : `${nm} 请把手举进画面（自动绑定，无需手势）`;
    }
    if (h.paused) return `${nm} 这一拍判不清是哪只手：先停一拍，不换人。`;
    if (h.held) return `${nm} 暂时离开画面：皮影保持最后姿态，手回来接着演。`;
    if (h.pinned) return `${nm} 空中松手中：签子都放开了，再捏住 0.4 秒抓回。`;
    // 人话读数：掌心/指尖正压着哪一副的哪一根（撑／袖签·左·右／掌心平移），不再是 ying-head 这种内部 id
    const b = bindings().find(x => x.hand === h.h);
    const bound = b && b.items.length
      ? b.items.map(it => `${it.finger}→${b.actorName}·${it.label}`).join(' ')
      : '这一拍没压住签子';
    return `${nm} ${live ? '直绑中' : '已停'} ${bound}${h.note ? ` · ${h.note}` : ''}`;
  });
  el.textContent = `摄像头运行中（${cam.delegate || '本地模型'}${cam.fpsMs ? ` · 每帧 ${cam.fpsMs.toFixed(0)}ms` : ''}）：看见 ${cam.detected} 只手 · 灵敏度 ${gain.toFixed(2)}×。` + bits.join(' / ');
}

function inDeck() { return document.body.classList.contains('deck-on'); }   // 只在演影操作台里存在（§1 起 start() 另按「演影档且未开留影」把关）   // 坞被排进演影操作台时归 grid 管，浮动定位一律让位
function camDockPlace(x, y) {
  const v = byId('cam-view');
  if (inDeck()) return;
  x = Math.max(4, Math.min(innerWidth - v.offsetWidth - 4, x));
  y = Math.max(4, Math.min(innerHeight - v.offsetHeight - 4, y));
  v.style.left = x + 'px'; v.style.top = y + 'px';
  v.style.right = 'auto'; v.style.bottom = 'auto';
}
function dockSaved() {
  try { const p = JSON.parse(localStorage.getItem('cam-dock-xy')); return Array.isArray(p) ? p : null; } catch { return null; }
}

// —— PART B §5：独立可拖动的实时摄像头窗 ——
// 第二块 <video> 挂的是同一路 MediaStream（activate/stop 里一起接驳），不是第二路摄像头：
// 中央骨架仍然只吃 #cam-video，识别、绑定、录制一条链路都不因此改道。
// 藏＝只藏这块窗：cam.on、识别循环、grabs、皮影姿态全部原样继续（X 探针在证这件事）。
const FLOAT_KEY = 'piying2.cam-float-xy';
const FLOAT_HIDE_KEY = 'piying2.cam-float-off';
let floatHidden = false;

const deckOn = () => document.body.classList.contains('deck-on');
const floatEl = () => document.getElementById('cam-float');

// 默认落位＝中央表演台的右上角：那里是横长画布 meet 落位后必然空出来的幕布边，压住它不遮皮影。
// 只在这格实在放不下（被右侧栏/别的浮窗占住）才往左下挪，挪完仍然要整块在视口里。
function floatDefault() {
  const v = floatEl();
  const host = document.getElementById('stage') || document.getElementById('canvas');
  if (!v || !host) return null;
  const r = host.getBoundingClientRect();
  const box = floatSize(v);
  const corner = document.getElementById('stage-corner');
  const top = corner ? corner.getBoundingClientRect().bottom + 8 : r.top + 10;
  const spots = [[r.right - box[0] - 12, top], [r.right - box[0] - 12, r.bottom - box[1] - 10],
    [r.left + 10, top], [r.right - box[0] - 12, r.top + 10]];
  for (const s of spots) { const q = floatClamp(s[0], s[1], box); if (!floatHitsPanel(q, box)) return q; }
  return floatClamp(spots[0][0], spots[0][1], box);
}
function floatSize(v) {
  const b = v.getBoundingClientRect();
  return [b.width || 184, b.height || 152];
}
const floatClamp = (x, y, box) => [Math.max(6, Math.min(innerWidth - box[0] - 6, x)),
  Math.max(6, Math.min(Math.max(6, innerHeight - box[1] - 6), y))];
// 「必要演影区域」＝左右四块辅助栏与录制复核面板；落位不许压在它们身上
function floatHitsPanel(q, box) {
  const r = { l: q[0], t: q[1], r: q[0] + box[0], b: q[1] + box[1] };
  for (const id of ['deck-cam', 'deck-left', 'deck-roster', 'deck-right', 'capture-panel']) {
    const el = document.getElementById(id);
    if (!el || !el.offsetParent) continue;
    const p = el.getBoundingClientRect();
    if (p.width < 2 || p.height < 2) continue;
    if (r.l < p.right - 2 && r.r > p.left + 2 && r.t < p.bottom - 2 && r.b > p.top + 2) return true;
  }
  return false;
}
function floatPlace(x, y) {
  const v = floatEl();
  if (!v) return null;
  const q = floatClamp(x, y, floatSize(v));
  v.style.left = `${Math.round(q[0])}px`; v.style.top = `${Math.round(q[1])}px`;
  v.style.right = 'auto'; v.style.bottom = 'auto';
  return q;
}
export function syncCamFloat() {
  const v = floatEl();
  if (!v) return false;
  // PART D §6 追加：浮窗在数字档与现实档都出现，且位置、尺寸完全一致（现实档中央是大幅实拍，
  // 这一小块跟着一起留着是用户要的「两个模式下显示位置一致」，不是重复占地方）。
  const show = deckOn() && cam.on && !floatHidden;
  document.body.classList.toggle('cam-float-on', show);
  const fv = document.getElementById('cam-float-video');
  if (fv) {
    if (fv.srcObject !== (cam.stream || null)) fv.srcObject = cam.stream || null;
    // 自动播放策略可能在第一次 play() 时拦下：每一拍都补一次，否则那块窗会永远停在黑帧上。
    if (cam.stream && fv.paused && fv.play) fv.play().catch(() => {});
  }
  v.dataset.live = String(!!(cam.stream && fv && fv.videoWidth > 0));
  const st = document.getElementById('cam-float-state');
  if (st) st.textContent = cam.on ? (live ? '识别中' : '已暂停') : cam.busy ? '启动中…' : '未开';
  syncFloatBtns();
  const eye = document.getElementById('cam-float-eye'), back = document.getElementById('cam-float-toggle');
  if (eye) eye.disabled = !cam.on;
  if (back) back.disabled = !cam.on;
  if (!show) return show;
  let saved = null;
  try { const p = JSON.parse(localStorage.getItem(FLOAT_KEY)); if (Array.isArray(p) && p.every(Number.isFinite)) saved = p; } catch {}
  // 存过的位置只要还在视口里就沿用（拖到哪儿是人自己定的）；只有被窗口变化挤出去时才重算默认落位。
  // 自动落位才做「不压四块辅助栏」的避让，见 floatDefault。
  const box = floatSize(v);
  const kept = saved && floatClamp(saved[0], saved[1], box).every((n, i) => Math.abs(n - saved[i]) < 1.5)
    ? saved : floatDefault();
  const q = floatPlace(...(kept || [innerWidth - box[0] - 10, 70]));
  try { localStorage.setItem(FLOAT_KEY, JSON.stringify(q)); } catch {}
  return show;
}
export function setCamFloatHidden(h) {
  floatHidden = !!h;
  try { localStorage.setItem(FLOAT_HIDE_KEY, floatHidden ? '1' : '0'); } catch {}
  syncFloatBtns();
  syncCamFloat();
  return !floatHidden;
}
export const isCamFloatHidden = () => floatHidden;
function syncFloatBtns() {
  for (const id of ['cam-float-eye', 'cam-float-toggle']) {
    const b = document.getElementById(id);
    if (!b) continue;
    b.setAttribute('aria-pressed', String(!floatHidden));
    b.classList.toggle('active', !floatHidden);
    b.textContent = floatHidden ? '👁‍🗨' : '👁';
    b.title = floatHidden
      ? '把实时画面窗放回来：摄像头一直开着，识别与三杆操纵都没停'
      : '收起这块实时画面窗：只影响你看不看得到自己，摄像头、识别、骨架、三杆、录制全部照旧';
  }
}
function bindCamFloat() {
  const v = floatEl();
  if (!v || v.dataset.bound) return;
  v.dataset.bound = '1';
  const head = v.querySelector('.cf-head');
  head.addEventListener('pointerdown', ev => {
    if (ev.button !== 0 || ev.target.closest('button')) return;
    const r = v.getBoundingClientRect(), sx = ev.clientX, sy = ev.clientY;
    try { head.setPointerCapture(ev.pointerId); } catch {}          // 合成事件下捕获失败不影响窗口内监听
    const move = e => floatPlace(r.left + e.clientX - sx, r.top + e.clientY - sy);
    const up = () => {
      head.removeEventListener('pointermove', move);
      head.removeEventListener('pointerup', up);
      const q = v.getBoundingClientRect();
      try { localStorage.setItem(FLOAT_KEY, JSON.stringify([q.left, q.top])); } catch {}
    };
    head.addEventListener('pointermove', move);
    head.addEventListener('pointerup', up);
    ev.preventDefault();
  });
  const eye = document.getElementById('cam-float-eye');
  if (eye) eye.onclick = () => setCamFloatHidden(true);
  const back = document.getElementById('cam-float-toggle');
  if (back) back.onclick = () => setCamFloatHidden(!floatHidden);
  window.addEventListener('resize', () => { if (deckOn()) syncCamFloat(); });
}
function dockDraggable() {                                          // 按住坞标题栏拖到任意位置，位置存 localStorage 下次还在
  const v = byId('cam-view');
  const head = v.querySelector('.camhead');
  const saved = dockSaved();
  if (saved) camDockPlace(saved[0], saved[1]);
  head.addEventListener('pointerdown', ev => {
    if (inDeck() || ev.button !== 0 || ev.target.closest('button')) return;
    const r = v.getBoundingClientRect(), sx = ev.clientX, sy = ev.clientY;
    try { head.setPointerCapture(ev.pointerId); } catch {}          // 合成事件/触控边缘下捕获失败不影响窗口内监听
    const move = e => camDockPlace(r.left + e.clientX - sx, r.top + e.clientY - sy);
    const up = () => {
      head.removeEventListener('pointermove', move);
      head.removeEventListener('pointerup', up);
      const q = v.getBoundingClientRect();
      localStorage.setItem('cam-dock-xy', JSON.stringify([q.left, q.top]));
    };
    head.addEventListener('pointermove', move);
    head.addEventListener('pointerup', up);
    ev.preventDefault();
  });
  window.addEventListener('resize', () => { if (v.style.left) camDockPlace(parseFloat(v.style.left), parseFloat(v.style.top)); });
}
export function __dockRestore() {                                   // 探针入口：走与开机恢复完全同一条落位码路
  const p = dockSaved();
  if (p) camDockPlace(p[0], p[1]);
}

export function bindGesture() {
  cam.video = byId('cam-video');
  if (!byId('cam-view')) return false;                              // 没有这块 UI：不报错，手势功能就是不启用
  byId('cam-dock-start').onclick = () => toggleCamera();               // 模块4：开与关合成这一枚（旧 #cam-stop 并进来），文本由 dock() 随状态切换
  { const dk = byId('deck-cam'); if (dk) dk.onclick = ev => {         // 操作台里的次级入口：坞收起时也够得着摄像头。§5/§6：面板里那些按钮（眼睛、模式、滑杆）各自只管自己，不能连带把摄像头关了
      if (ev.target.closest('button, input, select, label, a, .ctl-slot')) return; toggleCamera(); }; }
  byId('cam-dock-live').onclick = () => setLive(!live);
  {                                                       // #21 灵敏度滑杆：恢复上次值 + 即时生效 + 持久化
    const s = byId('ctrl-camgain');
    if (s) {
      let saved = 100;
      try { const n = Number(localStorage.getItem(GAIN_KEY)); if (n >= 50 && n <= 200) saved = n; } catch {}
      s.addEventListener('input', () => applyGain(s.value));
      applyGain(saved, false);                            // 只恢复显示与 gain，不回写存储
    }
  }
  byId('cam-view-toggle').onclick = () => viewCollapse(!byId('cam-view').classList.contains('collapsed'));
  {                                                             // 模块3：双显示模式开关 + 记住这台电脑上次看哪种（默认实拍）
    const b = byId('hand-mode-toggle');
    if (b) b.onclick = () => setHandMode(handMode === 'digital' ? 'real' : 'digital');
    let saved = null;
    try { const raw = localStorage.getItem(HAND_MODE_KEY); if (raw === 'digital' || raw === 'real') saved = raw; } catch {}
    // 本机从没选过＝不写 chosen，留给 applyDeckLayout 上台时按 §5 给「数字骨架」这个呈现默认值
    if (saved) { handModeChosen = true; setHandMode(saved, false); }
    else setHandMode('real', false);
  }
  {                                                             // PART I §2：骨架配色四档——设置浮层里几枚圆点，点一下实时换，主界面不加常驻钮
    const box = byId('skel-palette');
    if (box) {
      const wrap = box.querySelector('.pal-dots');
      if (wrap && !wrap.childElementCount) {
        for (const c of SKEL_COLORS) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'skel-dot';
          b.dataset.skel = c.id;
          b.style.setProperty('--dot', c.hex);
          b.setAttribute('role', 'radio');
          b.setAttribute('aria-checked', 'false');
          b.title = `${c.name} ${c.hex}：只改数字骨架线与关节点，三枚功能识别色与操纵杆不变（${c.hint}）`;
          b.onclick = () => setSkelColor(c.id);
          wrap.appendChild(b);
        }
      }
      let saved = 'gold';
      try { const raw = localStorage.getItem(SKEL_KEY); if (SKEL_COLORS.some(c => c.id === raw)) saved = raw; } catch {}
      setSkelColor(saved, false);
    }
  }
  {                                                             // PART 03 §6：角落小窗可藏。藏的是那块 canvas，video 原位不动、srcObject 不换、识别循环照跑
    const b = byId('cam-pip-toggle');
    if (b) b.onclick = () => setPipOn(!pipOn);
    const pip = byId('cam-pip');
    if (pip) { pip.onclick = () => setPipOn(false); pip.title = '点一下收起实拍小窗（摄像头继续开、识别继续跑）'; }
    let savedPip = true;
    try { savedPip = localStorage.getItem(PIP_KEY) !== '0'; } catch {}
    setPipOn(savedPip, false);
  }
  dockDraggable();
  {                                                             // PART B §5：独立实时画面窗。开机只恢复「藏没藏」，位置等到真出现时再落
    bindCamFloat();
    try { floatHidden = localStorage.getItem(FLOAT_HIDE_KEY) === '1'; } catch {}
    syncFloatBtns();
  }
  setLive(true);
  dock('off');
  window.addEventListener('pagehide', () => { for (const h of hands) dropHand(h); if (fetchOff) fetchOff(); });
  return true;
}
