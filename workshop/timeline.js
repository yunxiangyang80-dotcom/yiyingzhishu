// 时间轴：数据录制（姿势关键帧 + 输入轨）与确定性回放，机制移植自 1.0 stepTimeline/trackSeek 一族。
// 2.0 没有物理仿真，「补步」只推进 simClock（格数 n 照存，接口与 1.0 对齐）；
// 【结论·实测确认】输入轨当前为纯存档、回放走姿势关键帧：
// 把 track.frames 的 pointer/n 全部改坏，回放末帧位姿零变化（probe-real-performance），
// livePointer 记录只供将来驱动手势回放，不参与任何一帧渲染。
import { state, activeRodBindings } from './store.js';
import { renderAll, renderFlowFrame, composedPose } from './render.js';
import { livePointer } from './events.js';
import { isStageActive, pumpFrame, setPoseSource, rodGeomFor, rodsOfPiece } from './physics.js';
import { drum, gong } from './sfx.js';
import { snapBeat, flowOffset, ID, rodSetup, rodTipSeries, getEntityBBox, anchorWorld } from './math-utils.js';
import { snapshot as depthSnap, restore as depthRestore, step as depthStep, sliderValue as depthSliderValue } from './depth.js';

export const FIXED_DT = 1 / 60;   // 定步长：录制、回放、出片共用这一格时钟
export const MAX_SUBSTEPS = 4;    // 每帧最多补几步：宁可丢帧也不拖垮页面
const BEAT_TOL = 2 * FIXED_DT;    // 1.0：离最近拍点不到 2 帧就贴上去

let keys = [];                    // [{t, rot: 姿势快照}]
let track = null;                 // {rate, dt, init, frames:[{t,n,pointer}]}
let duration = 0;
let recording = false;
let playing = false;
let simClock = 0, simAccum = 0, recBegan = 0, recNext = 0, recCount = 0;
let raf = 0, lastNow = 0, recUiAt = 0;
let trackState = null;            // {frame, clock}：往前接着走，往回退就从头再演
let livePose = null;              // 回放/导出前的现场姿势，结束后原样交还
let liveDepth = null;             // 同上：现场离幕值（滑杆+手势 slot 表）的快照

// —— 拍点时钟（移植 1.0 L1380-1403 驱动侧；beats 真传给 snapBeat 与气口）——
let beats = [];
let clipBeats = [];              // 随 clip 持久化的拍点（功能B）：录制停止时冻结，回放/出片/存档都用它
let clipIdx = 0;                 // 当前镜头槽位：气口种子的一部分（1.0 flowJit L1364 clipIdx），多镜头时由宿主设置
let clipFlowIdx = 0;             // 随 clip 冻结的气口镜号（尾款B）：存档/回放/出片用它，换槽位载入不换气口相位
let beatEpoch = 0;
let beatNext = 0;
let beatKick = -1;

export function setBeats(list) {
  beats = [...list].filter(t => Number.isFinite(t) && t >= 0).sort((a, b) => a - b);
  beatNext = 0;
  return beats.length;
}

export function addBeat(t) {
  beats.push(t);
  beats.sort((a, b) => a - b);
  return beats.length;
}

export function resetBeatClock(epoch) {
  beatEpoch = epoch;
  beatNext = 0;
}

// 现场：这一格里过掉的拍点，一个一个踹（2.0 无物理，beatKick 序号留给气口包络与后续物理）
function stepBeats(now) {
  if (beatNext > 0 && beats[beatNext - 1] > now) {
    beatNext = 0;
    while (beatNext < beats.length && beats[beatNext] < now - 1e-9) beatNext++;
  }
  const before = beatKick;
  while (beatNext < beats.length && beats[beatNext] <= now) beatKick = beatNext++;
  if (beatKick !== before) drum();   // 这一格过掉了至少一个拍点：现场锣鼓伴奏的鼓
}

function currentClipTime() {
  if (playing) return playClock;
  if (recording) return simClock - recBegan;
  return simClock - beatEpoch;
}

export function tapBeat() {      // 跟敲：把这一刻记成拍点（1.0 tapBeat L3686）；跟敲落拍鸣锣
  const t = Math.round(currentClipTime() * 1000) / 1000;
  gong();
  return { n: addBeat(t), t };
}

// 2.0 气口不进 keys，回放/出片也要补拍点包络；单镜头模型下等价于「有拍点就算」
export function beatsApplyTo(list = beats) {
  return list.length > 0;
}

// —— 气口层状态：render/events 经 flowRot 取用，不进 keys ——
let flowEnabled = true;
let flowAmp = 1;                 // 1.0 ctrl.airflow/30 的线性档，默认满档

// 梢部最大、躯干≈0；目录外零件取 0.3
const FLOW_WEIGHTS = {
  'ying-f1': 1, 'ying-f2': 1, 'ying-f3': 1, 'ying-tail': 1, 'ying-cres1': 1, 'ying-cres2': 1,
  'ying-barL': 0.6, 'ying-barR': 0.6,
  'ying-head': 0.4, 'ying-dome': 0.2, 'ying-cone': 0,
};

export function flowRot(entity, rot) {
  if (!entity || !flowEnabled) return rot;
  const w = FLOW_WEIGHTS[entity.id] ?? 0.3;
  if (!w) return rot;
  // 回放/出片用 clip 自己的拍点+镜号：刷新或换槽载入也保持录制时的气口相位（尾款B）
  // 「回放态」= playing / exporting / trackSeek 已建立游标（探针直接 renderFrame 也算）
  const replay = playing || exporting || trackState !== null;
  const list = replay && clipBeats.length ? clipBeats : beats;
  const idx = replay ? clipFlowIdx : clipIdx;
  return rot + flowOffset(simClock, entity.id, w * flowAmp, list, idx);
}

export function setFlowEnabled(on) { flowEnabled = !!on; }
export function isFlowEnabled() { return flowEnabled; }
export function setFlowAmp(v) { flowAmp = Number(v) || 0; }
export function getBeats() { return [...beats]; }
export function setClipIdx(n) { clipIdx = Number.isInteger(n) && n >= 0 ? n : 0; }   // 多镜头槽位（1.0 clips.indexOf(flowClip)）
export function getClipIdx() { return clipIdx; }

// —— 最小乙：1.0 rodWorld 单杆移植（两质点弹簧滞后 + 杆微晃），按格时钟现算、不进 keys ——
// 门控 rodsEnabled 默认关：关着渲染树不加层，导出与无杆基线逐帧全同（回归不破）。
let rodsEnabled = false;
let rodFollow = 0.6;                 // 1.0 ctrl.rodFollow 默认档（L707）
let clipRodLag = null;               // {entityId: {setup:{rodAng,rodLen}, lag:[rad/格]}}，stop() 冻结、随 clip 存档
export function setRodsEnabled(on) { rodsEnabled = !!on; }
export function isRodsEnabled() { return rodsEnabled; }
export function simTime() { return simClock; }   // 杆与气口共用同一格时钟的读数

// #24 灯影氛围用：拍点表与「回放尺」同气口 flowRot 逐字同口径；倒查键帧姿势供重影（无 clip=null）
export function moodBeats() {
  const replay = playing || exporting || trackState !== null;
  return [...(replay && clipBeats.length ? clipBeats : beats)];
}
export function pastPose(t) { return poseAt(t); }

const DEG2RAD = Math.PI / 180;

// 静置设计系：track.init.pose 的并集包围盒（1.0 design.center/span 的等价物）
function rodDesignOf(pose) {
  const boxes = pose.entities.map(getEntityBBox);
  const x0 = Math.min(...boxes.map(b => b.x0)), x1 = Math.max(...boxes.map(b => b.x1));
  const y0 = Math.min(...boxes.map(b => b.y0)), y1 = Math.max(...boxes.map(b => b.y1));
  return { center: [(x0 + x1) / 2, (y0 + y1) / 2], span: Math.max(x1 - x0, y1 - y0) };
}

// stop() 后调用：对每个零件按格重放「皮角(含气口) -> 末端 tip 弹簧」，存 tip-theta 滞后序列
function buildRodLag() {
  if (!keys.length || !track) return;
  const pose = track.init.pose;
  const design = rodDesignOf(pose);
  const nGrid = Math.max(2, Math.round(duration / FIXED_DT) + 1);
  // 明确绑过杆的角色：回放侧改走物理层同一份 buildPlan（同一选杆、同一杆根），
  // 于是实时演影 / 回放 / 出片三处看到的是同一根签子。一份绑定都没有＝下面整段旧路逐字不动。
  const offStage = state.mode === 'stage' ? null : activeRodBindings();
  const frozen = track.init.rods?.byPiece;   // 录制当时存的绑定；老档没有则回落到当场/缓冲
  const plans = new Map();
  const planFor = rods => {
    if (!plans.has(rods)) plans.set(rods, rodGeomFor(pose.entities, pose.mounts || [], rods, design));
    return plans.get(rods);
  };
  clipRodLag = {};
  for (const ent of pose.entities) {
    const e = pose.entities.find(x => x.id === ent.id);
    if (pose.mounts && pose.mounts.find(m => m.childId === e.id && m.rigid)) continue;   // 关节编辑：刚性融合件不出杆
    const rods = frozen?.[e.id] ?? (rodsOfPiece(e.id) || offStage);
    const bound = rods ? planFor(rods) : null;
    const root = bound ? bound.roots.get(e.id) : null;
    // 挂杆的就是 buildPlan 选出来的那几节：其余零件不再各出一根「看着像杆」的签子，
    // 现场三根、回放三根，两头数得清。一棵都没选中（整副刚性）时保留旧的装饰杆口径。
    if (bound && bound.picks.length && !root) continue;
    const anchor = e.anchors[0];
    const mount = state.mounts.find(m => m.childId === e.id);
    const parent = mount ? pose.entities.find(x => x.id === mount.parentId) : null;
    const setup = root
      ? { rodAng: root.dir, rodLen: root.len }
      : rodSetup({ com: [e.x, e.y], box: getEntityBBox(e), parentCom: parent ? [parent.x, parent.y] : null }, design);
    const desired = [];
    for (let k = 0; k < nGrid; k++) {
      const t = k * FIXED_DT;
      const p = poseAt(t);
      const rot = p ? (p.entities.find(x => x.id === e.id)?.rot ?? e.rot ?? 0) : (e.rot ?? 0);
      desired.push((rot + flowOffset(t, e.id, (FLOW_WEIGHTS[e.id] ?? 0.3) * flowAmp, clipBeats.length ? clipBeats : beats, clipFlowIdx)) * DEG2RAD);
    }
    const tip = rodTipSeries(desired, rodFollow);
    clipRodLag[e.id] = {
      setup, anchorId: root ? null : anchor?.id ?? null, lag: tip.map((v, k) => v - desired[k]),
      ...(root ? { local: root.local, rodKey: root.rodKey, color: root.color } : {}),
    };
  }
}

// 渲染/出片侧：这一格该零件的杆几何（世界系）；门控关、无杆数据、穹锥类都回 null
export function rodGeomAt(entity, t) {
  if (!rodsEnabled || !clipRodLag || !entity) return null;
  const rod = clipRodLag[entity.id];
  if (!rod) return null;
  const k = Math.max(0, Math.min(rod.lag.length - 1, Math.round(t / FIXED_DT)));
  // 绑过杆的：杆根取绑定操纵点的本地坐标（可以是翼尖、尾梢，不必是铆钉）；
  // 没绑的（含所有旧 clip）仍按 anchorId 找铆钉，认不到回落第一颗——老档一位都不跳。
  const a = rod.local ? { lx: rod.local[0], ly: rod.local[1] }
    : entity.anchors.find(x => x.id === rod.anchorId) || entity.anchors[0];
  const pivot = a ? anchorWorld(entity, a) : { x: entity.x, y: entity.y };
  const replay = playing || exporting || trackState !== null;
  const list = replay && clipBeats.length ? clipBeats : beats;
  const idx = replay ? clipFlowIdx : clipIdx;
  const theta = flowRot(entity, entity.rot ?? 0) * DEG2RAD;
  const rodJit = flowOffset(t, 'rod:' + entity.id, flowAmp, list, idx) * DEG2RAD;   // 1.0 L1332 无分级权重：气口滑杆档直接乘
  let dir = rod.setup.rodAng + theta + rodJit + rod.lag[k];
  if (entity.flip === -1) dir = Math.PI - dir;   // #23 翻面键帧：杆随件一起镜像（pivot 已是镜像系位）
  return {
    x1: pivot.x, y1: pivot.y,
    x2: pivot.x + Math.cos(dir) * rod.setup.rodLen,
    y2: pivot.y + Math.sin(dir) * rod.setup.rodLen,
    ...(rod.color ? { color: rod.color, rodKey: rod.rodKey, side: rod.local ? 'bound' : null } : {}),
  };
}

const clamp01 = v => Math.max(0, Math.min(1, v));

export function snapshotPose() {
  return structuredClone({ entities: state.entities, mounts: state.mounts });
}

// 键帧采样：登台时录「画面显示的那一份」（渲染合成处 = 基态 ⊕ 全部物理贡献，不含气口）；
// 组装台没有合成层，回落 store 原值。livePose / init / 交还仍用 snapshotPose 的 store 原值，
// 免得物理偏移被写回组装体。
function recordPose() {
  const c = composedPose();
  return structuredClone(c ?? { entities: state.entities, mounts: state.mounts });
}

function poseAt(t) {
  if (!keys.length) return null;
  let k = keys[0];
  for (const key of keys) {
    if (key.t <= t + 1e-9) k = key;
    else break;
  }
  return k.rot;
}

// 键帧离幕轨：与 poseAt 同一把「取最近一个不晚于 t 的键」的尺子；老档键帧没有 d = 全贴幕
function depthAt(t) {
  if (!keys.length) return null;
  let k = keys[0];
  for (const key of keys) {
    if (key.t <= t + 1e-9) k = key;
    else break;
  }
  return k.d ?? null;
}

// 静默落姿势：不走 dispatch，避免回放/导出帧污染撤销栈
function applyPose(pose, d) {
  if (!pose) return;
  state.entities = structuredClone(pose.entities);
  state.mounts = structuredClone(pose.mounts);
  depthRestore(d ?? null);   // undefined（调用方没传）与 null（键帧无 z 轨）一律贴幕
  updateDepthUi();
  renderAll();
}

// 滑杆读数跟着回放走：所见即所得——画面是几，滑杆就是几
function updateDepthUi() {
  const rng = document.getElementById('ctrl-depth');
  if (!rng) return;
  const v = Math.round(depthSliderValue() * 100);
  if (rng.valueAsNumber !== v) rng.value = String(v);
  const out = document.getElementById('depth-out');
  if (out) out.textContent = String(v);
}

// 开录那一刻冻结三杆绑定：按「件 → 该件所属那副的绑定」存，同副共享同一个对象，
// 免得回放/出片时当场 actors 已散、store 缓冲又被人改过，杆位就和演影时不是同一根了。
function snapshotRods() {
  const off = state.mode === 'stage' ? null : activeRodBindings();
  const byPiece = {};
  const shared = new Map();
  for (const e of state.entities) {
    const r = rodsOfPiece(e.id) || off;
    if (!r) continue;
    if (!shared.has(r)) shared.set(r, structuredClone(r));
    byPiece[e.id] = shared.get(r);
  }
  return Object.keys(byPiece).length ? { byPiece } : null;
}

function trackInit() {
  return {
    // 取景矩阵：2.0 目前是固定 viewBox，存单位阵 + k=1，接口与 1.0 frame.root/frame.k 对齐
    view: { root: { ...ID }, k: 1, vb: { w: state.canvas.w, h: state.canvas.h } },
    pose: snapshotPose(),
    rods: snapshotRods(),
  };
}

function trackFrame(t) {
  return { t, n: Math.round(simClock / FIXED_DT), pointer: { ...livePointer } };
}

// —— 录制 ——

export function start() {
  stopPlay();
  keys = [];
  duration = 0.1;
  simClock = 0; simAccum = 0;
  recBegan = 0; recNext = 0; recCount = 0;
  track = { rate: 30, dt: FIXED_DT, init: trackInit(), frames: [] };
  trackState = null;
  clipBeats = [];
  clipFlowIdx = clipIdx;          // 尾款B：开录即冻结镜号，之后宿主换槽不影响这一镜的种子
  clipRodLag = null;
  resetBeatClock(0);              // 拍点计时对齐录制起点（1.0 L3930-3933）
  livePose = snapshotPose();
  liveDepth = depthSnap();        // 离幕值与姿势同进同出：录制/回放结束原样交还现场
  recording = true;
  lastNow = 0;
  startClock();
  return track;
}

function stepFixed() {
  simClock += FIXED_DT;
  if (beats.length) stepBeats(simClock - beatEpoch);
  if (!recording) return;
  const elapsed = simClock - recBegan;
  // 时长往上取整：往下取会把 0.1 格之间的帧压到同一个 t 上
  const d = Math.max(0.1, Math.ceil(elapsed * 10 - 1e-9) / 10);
  const interval = Math.max(1 / 30, elapsed / 2400);   // 帧再多也不超过 2400 帧
  while (recNext <= elapsed + 1e-9) {
    const pose = recordPose();
    const tRaw = Math.min(recNext, d);
    const lastT = keys.length ? keys[keys.length - 1].t : undefined;
    const t = snapBeat(tRaw, beats, BEAT_TOL, lastT);   // 真传 beats + 1.0「这一帧不吸」avoid 分支
    const fr = trackFrame(t);
    const last = keys[keys.length - 1];
    const dz = depthSnap();                       // 离幕值随键帧同格采样：录制里的手推拉也进档案
    if (last && Math.abs(last.t - t) < 1e-4) {          // 同 t 去重：覆写最后一帧而非追加
      last.rot = pose;
      last.d = dz;
      track.frames[track.frames.length - 1] = fr;
    } else {
      keys.push({ t, rot: pose, d: dz });
      track.frames.push(fr);
    }
    recNext = ++recCount * interval;                    // 按帧号乘出来，不累加：累加久了会漂
    duration = d;
  }
}

// 定步长推进：墙钟零头攒入 simAccum，凑满一格走一格；超过补步上限直接丢欠账、不追帧
export function step(dt) {
  simAccum += Math.min(0.05, dt);
  let steps = 0;
  while (simAccum >= FIXED_DT && steps < MAX_SUBSTEPS) {
    stepFixed();
    simAccum -= FIXED_DT;
    steps++;
  }
  if (simAccum > FIXED_DT) simAccum = 0;
}

export function stop() {
  if (!recording) return null;
  recording = false;
  const len = Math.max(0.1, simClock - recBegan);
  const lastT = keys.length ? keys[keys.length - 1].t : 0;
  const d = Math.max(0.1, Math.round(Math.min(len, lastT + 0.4) * 10) / 10);   // 末尾卡住不动的那段不算
  duration = d;
  clipBeats = [...beats];                                        // 功能B：拍点随 clip 冻结，存档/回放用录制时那一份
  if (track) {
    track.frames = track.frames.filter(f => f.t <= d + 1e-9);                  // 时长截到哪儿，输入轨截到哪儿
    const fr = track.frames;
    track.rate = fr.length > 1
      ? Math.round((fr.length - 1) / ((fr[fr.length - 1].t - fr[0].t) || 1) * 10) / 10
      : 0;
  }
  trackState = null;
  buildRodLag();                                            // 最小乙：按格重放姿势，冻结 tip-theta 滞后序列
  updateLengthUi();                // 谁调用 stop() 都要把「结束录制」文本换回「开始录制」
  return { duration: d, keys: keys.length, frames: track ? track.frames.length : 0, rate: track ? track.rate : 0 };
}

// —— 回放 ——

function trackStepsOf(f) {   // 按录的时候真走过的格数补；老数据无 n 回退 t/FIXED_DT，上限 600 格
  const frames = track.frames;
  const at = i => Number.isFinite(frames[i].n) ? frames[i].n : Math.max(1, Math.round(frames[i].t / FIXED_DT));
  return Math.max(0, Math.min(600, at(f) - (f > 0 ? at(f - 1) : 0)));
}

function trackRoot() {       // 轨里存了取景就用存的，没存就按 0 秒现算一套
  const s = track && track.init.view;
  if (s && s.root && Number.isFinite(s.k)) return { root: { ...s.root }, k: s.k };
  return { root: { ...ID }, k: 1 };
}

function trackReset() {
  applyPose(track.init.pose);
  trackRoot();               // 第一帧恢复录制时取景（2.0 为固定 viewBox，先走机制）
  simClock = 0;
  trackState = { frame: -1, clock: 0 };
}

export function trackSeek(pr) {
  if (!track || !track.frames.length) {
    const t = clamp01(pr) * duration;
    applyPose(poseAt(t), depthAt(t));
    return null;
  }
  const frames = track.frames;
  const time = clamp01(pr) * (duration || frames[frames.length - 1].t || 1);
  let n = 0;
  while (n < frames.length - 1 && frames[n + 1].t <= time + 1e-9) n++;
  if (!trackState || n < trackState.frame) trackReset();
  else simClock = trackState.clock;
  while (trackState.frame < n) {
    trackState.frame++;
    const steps = trackStepsOf(trackState.frame);
    for (let i = 0; i < steps; i++) simClock += FIXED_DT;   // 2.0 无仿真体：补步即推进格时钟
  }
  trackState.clock = simClock;
  const ft = frames[trackState.frame].t;
  applyPose(poseAt(ft), depthAt(ft));
  return ft;
}

// 归一化时间渲染一帧（导出与播放共用，保证逐帧可复现）
export function renderFrame(pr) {
  trackSeek(pr);
  return snapshotPose();
}

let exporting = false;

export function beginExport() {
  stopPlay();
  recording = false;
  recConfirmClear();
  updateLengthUi();                 // 导出把录制状态强制归零，合一按钮的文本要跟着回位
  exporting = true;
  // 交付4：出片和播放一样，画面只由 keys 说话。登台里不切这一位，
  // 渲染层会拿现场物理的合成姿势盖住键帧（stageViews 优先），出的就不是这一镜了。
  setPoseSource('clip');
  if (!livePose) livePose = snapshotPose();
  if (!liveDepth) liveDepth = depthSnap();
}

export function endExport() {
  exporting = false;
  setPoseSource('live');
  trackState = null;               // 导出结束交还现场：气口不再按 clip 冻结镜号走
  if (livePose) { applyPose(livePose, liveDepth); livePose = snapshotPose(); liveDepth = depthSnap(); }
}

// —— 播放（rAF 驱动，实时钟） ——

let playClock = 0, playLast = 0;

function playLoop() {
  if (!playing) return;
  const now = performance.now();
  if (playLast) playClock += Math.min(0.05, (now - playLast) / 1000);
  playLast = now;
  if (playClock >= duration) {
    renderFrame(1);
    stopPlay();
    updateLengthUi();
    return;
  }
  renderFrame(playClock / duration);
  updateLengthUi();
  requestAnimationFrame(playLoop);
}

export function play() {
  if (!keys.length || playing) return false;
  if (!livePose) livePose = snapshotPose();
  if (!liveDepth) liveDepth = depthSnap();
  playing = true;
  setPoseSource('clip');           // 登台里按播放：画面交还给关键帧，物理暂停插手
  playClock = 0;
  playLast = 0;
  requestAnimationFrame(playLoop);
  updateLengthUi();                 // 按钮合一后，任何入口（空格键/探针/程序）开始回放都要把文本改成「停止回放」
  return true;
}

export function stopPlay() {
  playing = false;
  setPoseSource('live');           // 回到现场：登台模式重新由物理层摆画面
  trackState = null;               // 回播放行：现场气口回到镜号槽位 clipIdx 的走法
  if (livePose && !recording) {
    applyPose(livePose, liveDepth);
  }
  updateLengthUi();
}

export function isPlaying() { return playing; }

// —— 主循环：常驻走时（现场气口要有时钟）+ 录制采样 + 10Hz 时长 UI ——

function startClock() {
  if (!raf) raf = requestAnimationFrame(tick);
}

function tick() {
  raf = requestAnimationFrame(tick);
  if (exporting) return;          // 导出独占渲染：栅格化是异步的，中途重绘会污染帧内容
  const now = performance.now();
  const dt = lastNow ? (now - lastNow) / 1000 : 0;
  lastNow = now;
  step(dt);
  if (recording && now - recUiAt > 100) { recUiAt = now; updateLengthUi(); }
  if (isStageActive()) {          // 登台：物理自己攒格走步，画面每帧重合成（基态 ⊕ 物理偏移 ⊕ 气口）
    pumpFrame(dt);
    depthStep(dt);                // 手势松开后的离幕缓出，也搭这趟车
    renderAll();
    return;
  }
  const zBusy = depthStep(dt);    // 台下：只有缓动中的那几帧需要补画
  if ((flowEnabled && !livePointer.down) || zBusy) renderFlowFrame();   // 气口逐帧呼吸；只重画画面层，属性面板 DOM 不重建（否则按钮永远点不中）
}

// —— 最小控件绑定（只加控件，不动布局结构） ——

function updateLengthUi() {
  const span = document.getElementById('tl-length');
  if (span) span.textContent = `${duration.toFixed(1)}s`;
  // 模块4：按钮合一。文本写的是「再点一下会怎样」，所以录制中显示「结束录制」，回放中显示「停止回放」；
  // 旧 #tl-stop / #tl-stopplay 不再存在，停止动作仍走同一个 stop()/stopPlay() 口，逻辑一行没改。
  const rec = document.getElementById('tl-record');
  if (rec) {
    rec.textContent = recording ? '结束录制' : (recConfirm ? '覆盖重录？' : '开始录制');
    // §6 那颗钮在演影栏里要一眼看出「此刻正在录」：样式只读这个状态标记，文本口径一字未改
    rec.dataset.recording = String(!!recording);
    rec.dataset.confirm = String(!!recConfirm);
  }
  const pb = document.getElementById('tl-play');
  if (pb) pb.textContent = playing ? '停止回放' : '播放';
}

// 覆盖重录二次确认（1.0 recConfirm 语义）：已有表演时首点只提示，再点才覆盖。
// 模块4 把「停止」合进这一枚按钮后，确认态多了 3 秒自动退回——想反悔不用另找按钮，放着不点就退回「开始录制」，
// 原来那段表演原封不动。这条不是放宽：它是合一之后必须补上的反悔口。
const CONFIRM_MS = 3000;
let recConfirm = false;
let confirmTimer = null;
function recConfirmHold() {
  recConfirm = true;
  clearTimeout(confirmTimer);
  confirmTimer = setTimeout(() => { recConfirm = false; updateLengthUi(); }, CONFIRM_MS);
}
function recConfirmClear() {
  recConfirm = false;
  clearTimeout(confirmTimer);
}

// 第二期：登台录制的门开了（抓杆表演写进时间轴）。组装台与登台的录制走同一条 start/stop 管线，
// 唯一区别是键帧采样的来源（见 recordPose）。
export function refreshRecordGate() {
  const rec = document.getElementById('tl-record');
  const stop = document.getElementById('tl-stop');      // 模块4 起这个按钮已合进 #tl-record；留着只为兼容，节点不存在即跳过
  for (const b of [rec, stop]) {
    if (!b) continue;
    b.disabled = false;
    b.title = '';
  }
  updateLengthUi();
}

// 模块6：只有「按一下结束录制」才算一段演完了。探针/导出器直接调 stop() 不算——
// 资源库不该被测试脚本塞满假演出，也不该在导片过程中给自己存一份。
function announceRecorded() {
  try { document.dispatchEvent(new CustomEvent('piying2:recorded', { detail: serializeClip() })); } catch { /* 存档是锦上添花 */ }
}

export function bindTimelineControls() {
  startClock();
  const recBtn = document.getElementById('tl-record');
  recBtn.onclick = () => {
    if (recording) {
      recConfirmClear();
      stop();
      announceRecorded();
    } else if (keys.length && !recConfirm) {
      recConfirmHold();
      recBtn.textContent = '覆盖重录？';
      updateLengthUi();
      return;
    } else {
      recConfirmClear();
      start();
    }
    updateLengthUi();
  };
  // 播放与停止回放同属一枚按钮（与空格键 isPlaying()?stopPlay():play() 完全同一条口）
  const playBtn = document.getElementById('tl-play');
  playBtn.onclick = () => { recConfirmClear(); playing ? stopPlay() : play(); updateLengthUi(); };
  updateLengthUi();
}

// —— 只读接口（探针/导出器用） ——

export function info() {
  return {
    recording, playing, duration,
    keyCount: keys.length,
    trackFrames: track ? track.frames.length : 0,
    trackRate: track ? track.rate : 0,
    simClock,
  };
}

export function getClip() {
  return { keys, track, duration, beats: [...clipBeats], clipIdx: clipFlowIdx };
}

// —— clip 存档（功能B+尾款B+最小乙）：beats/镜号/杆滞后序列与 keys 同存 ——
export function serializeClip() {
  if (!keys.length) return null;
  return JSON.parse(JSON.stringify({
    v: 3, duration, keys, track, beats: clipBeats, clipIdx: clipFlowIdx,
    rodFollow, rods: clipRodLag,
  }));
}

export function loadClip(data) {
  if (!data || !Array.isArray(data.keys)) return false;
  keys = structuredClone(data.keys);
  track = data.track ? structuredClone(data.track) : null;
  duration = Number(data.duration) || 0;
  clipBeats = Array.isArray(data.beats) ? [...data.beats] : [];
  clipFlowIdx = Number.isInteger(data.clipIdx) && data.clipIdx >= 0 ? data.clipIdx : 0;
  beats = [...clipBeats];          // 现场拍点表同步恢复，行为与录制后继续敲拍一致
  if (data.v >= 3 && data.rods) {
    rodFollow = Number.isFinite(data.rodFollow) ? data.rodFollow : 0.6;
    clipRodLag = structuredClone(data.rods);
  } else {
    buildRodLag();                 // 老档没存序列：用同一把纯函数现算，结果与录制时一致
  }
  beatEpoch = 0;
  beatNext = 0;
  trackState = null;
  simClock = 0;
  livePose = snapshotPose();
  liveDepth = depthSnap();
  return true;
}
