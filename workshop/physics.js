// 登台物理：v1（8b5ca6c2 皮影手台-测试树.html）抓杆回路逐字移植。
// 状态全在本模块：phys.grabs / phys.pieces / rig / bodyDrag 都不进 store、不进 undo、不进存档。
// 口径：物理内部一律「弧度」（与 v1 相同），只在交给渲染层的 stagePoseMap 里换算成度。
import { state, activeRodBindings } from './store.js';
import {
  mul, applyMatrix, getEntityBBox, anchorWorld, rotatePoint, rodSetup, flowOffset,
} from './math-utils.js';
import { ROD_SLOTS, sideOfRod } from './character.js';
import { designView, stageView, setStageFraming, syncStageView } from './stageView.js';

const DEG2RAD = Math.PI / 180;
const FIXED_DT = 1 / 60;                 // 与 timeline 同一格时钟
const MAX_FRAME_DT = 0.1;                // 单帧最多补 100ms：切标签页回来不追帧
const MAX_SUBSTEPS = Math.ceil(MAX_FRAME_DT / FIXED_DT);
const HAND_R = 28;                       // v1 L2209：把手认领半径 28 CSS px
const MAX_TOUCH_PER_ACTOR = 3;           // v1 L2519：主杆 1 + 两手杆 2
const MAX_TOUCH_TOTAL = 12;              // v1 L2520：全台并发上限
const PIECE_LIMIT_DEG = 60;              // v1 L2521 piece-limit 的默认值；#22 起可被 mount.lo/hi 逐节覆盖

// v1 L1294 rotAbout（弧度版）：math-utils 的同名函数收度，物理层一律弧度，故本地留一份
const rotAboutRad = (cx, cy, th) => {
  const c = Math.cos(th), s = Math.sin(th);
  return { a: c, b: s, c: -s, d: c, e: cx - c * cx + s * cy, f: cy - s * cx - c * cy };
};

// v1 L1646 newPhys 的常数 + ctrl（L700-716）里物理这一层用得到的默认值
// params 挂在模块上而不是 phys 上：进出登台不重置用户调过的档位
const PARAMS = {
  g: 270, stiff: 8, damp: 3, tau: .12, rodFollow: .6,
  mode: 'sway', follow: 55, swing: 55,
};
function newPhys() {
  return {
    running: true, wasRunning: false, gust: 0, breezePhase: 0, clock: 0,
    grabs: new Map(),                                  // pointerId → 这一个触点认领的那一节
    pieces: new Map(),                                 // pieceId → 该节的全部动态量
    params: PARAMS,
  };
}
let phys = newPhys();

// —— 多角色（第二期）：台上最多两副皮影，各持一套 plan/phys/rig/bodyDrag/格时钟，互不串杆 ——
// 下面的物理内部函数（stepPhysics / stepFollow / stepLive / pieceMatrix / advanceGrabOne …）一行不动，
// 它们照旧读模块级这四个变量；useActor/leaveActor 只负责在每次调用前把指针对准当前角色。
let actors = [];                 // [{slot, name, entities, mounts, plan, phys, rig, bodyDrag, physAccum}]
let bound = null;                // 当前绑定的角色
let pointerOwner = new Map();    // pointerId → 角色：松手/移动都按这个找回本人
let lastTouched = null;          // #23：最近真正抓住/拖动过的角色（快捷键翻面默认作用于它）
let plan = null;                 // 当前绑定角色的静置结构
let rig = { tx: 0, ty: 0, vx: 0, vy: 0 };
let bodyDrag = null;
let active = false;
let poseSource = 'live';       // 'live'=物理姿势；'clip'=回放/导出时交还给 keys
let physAccum = 0;

const MAX_ACTORS = 2;              // 交付物3：登台选角 1–2

function useActor(a) {
  bound = a;
  plan = a.plan; phys = a.phys; rig = a.rig; bodyDrag = a.bodyDrag; physAccum = a.physAccum;
  return a;
}
function leaveActor() {
  if (!bound) return;
  bound.rig = rig; bound.bodyDrag = bodyDrag; bound.physAccum = physAccum;
  bound = null;
}
function withActor(a, fn) {
  useActor(a);
  try { return fn(); } finally { leaveActor(); }
}
const actorOfPiece = id => actors.find(a => a.plan && a.plan.byId.has(id)) || null;
function actorOfPointer(pid) {
  if (pointerOwner.has(pid)) return pointerOwner.get(pid);
  return actors.find(a => a.phys.grabs.has(pid) || a.bodyDrag?.pid === pid) || null;
}

// PART C §4：一手一影的「手别」——合成触点号里就编着这只手是谁（gesture-0..2＝左手三指、
// gesture-3..5＝右手三指、gesture-body-N＝第 N 只手的整副平移）。鼠标等非手势触点返回 null，
// 不参与手势之间的排他（鼠标接管某一根杆仍是原有口径）。
function handOf(pid) {
  const s = String(pid);
  const b = /^gesture-body-(\d+)$/.exec(s);
  if (b) return Number(b[1]);
  const r = /^gesture-(\d+)$/.exec(s);
  return r ? Math.floor(Number(r[1]) / 3) : null;
}
// 这一副皮影此刻被哪只手势手占着（null＝没有手势手在驱动它）
function handOwnerOf(a) {
  for (const g of a.phys.grabs.values()) { const h = handOf(g.pid); if (h !== null) return h; }
  return a.bodyDrag ? handOf(a.bodyDrag.pid) : null;
}
export function handSlotOwner(slot) {
  const a = actors.find(v => v.slot === slot);
  return a ? handOwnerOf(a) : null;
}

const dyn = id => phys.pieces.get(id);
const grabOf = id => {                                  // v1 L1654：一节最多被一个触点认领
  for (const g of phys.grabs.values()) if (g.id === id) return g;
  return null;
};

// —— 结构：把 2.0 的「零件中心 + 挂载铆钉」折成 v1 的父链矩阵 ——
// 每节的自变换 = T（把本件本地系摆到父件系的静置位）∘ 绕铆钉转 θ；
// T 只算一次，θ=0 时整棵树精确落回组装时的位姿（A5 的根据）。
// rodDesign：杆的静置方向/长度按哪一块「设计框」算。默认用本件自己的并集包围盒；
// 台上两副皮影时必须由 stageActors 传全台并集进来——冻结的回放侧（timeline.js rodDesignOf）
// 只认 clip 里那一份姿势的并集，两边用同一个框，现场杆头和回放杆头才指同一个方向。
function buildPlan(entities = state.entities, mounts = state.mounts, rodDesign = null, rods = null) {
  if (!entities.length) return null;
  const byId = new Map(entities.map(e => [e.id, e]));
  const mountOf = new Map(mounts.map(m => [m.childId, m]));
  const boxes = entities.map(getEntityBBox);
  const x0 = Math.min(...boxes.map(b => b.x0)), x1 = Math.max(...boxes.map(b => b.x1));
  const y0 = Math.min(...boxes.map(b => b.y0)), y1 = Math.max(...boxes.map(b => b.y1));
  const design = {
    center: [(x0 + x1) / 2, (y0 + y1) / 2],
    span: Math.max(x1 - x0, y1 - y0),
    box: { w: x1 - x0, h: y1 - y0 },
  };

  const nodes = entities.map(e => {
    const m = mountOf.get(e.id);
    const parent = m ? byId.get(m.parentId) : null;
    const pa = m && parent ? parent.anchors.find(a => a.id === m.parentAnchorId) : null;
    const ca = m ? e.anchors.find(a => a.id === m.childAnchorId) : null;
    let al = ca ? [ca.lx, ca.ly] : [0, 0];             // 转轴以本件的本地坐标表示
    const parentPoint = parent ? anchorWorld(parent, pa ?? { lx: 0, ly: 0 }) : null;
    if (m?.pivotOnParent && parentPoint) {
      al = rotatePoint(parentPoint.x - e.x, parentPoint.y - e.y, -e.rot);
    }
    const phi = (parent ? e.rot - parent.rot : e.rot) * DEG2RAD;
    const t = parent
      ? rotatePoint(e.x - parent.x, e.y - parent.y, -parent.rot)
      : [e.x, e.y];
    const c = Math.cos(phi), s = Math.sin(phi);
    let T = { a: c, b: s, c: -s, d: c, e: t[0], f: t[1] };
    // 刚性融合（关节编辑）：自变换改由 rel 定义——和渲染层 viewResolver 同一条公式，
    // 物理位姿与画面位姿逐位相等；θ 被 stepPhysics 钉死为 0，这一件就完全跟着父件刚体走。
    const rigid = !!(m && m.rigid);
    if (rigid && m.rel) {
      const rc = Math.cos(m.rel.lrot * DEG2RAD), rs = Math.sin(m.rel.lrot * DEG2RAD);
      T = { a: rc, b: rs, c: -rs, d: rc, e: m.rel.lx, f: m.rel.ly };
    }
    return {
      id: e.id, parentId: parent ? parent.id : null, parent: parent || null,
      w: e.w, h: e.h, al, T,
      rigid,
      // 单节拧转上下限（#22）：挂载可标 lo/hi（度，相对静置位）；缺省=对称 ±PIECE_LIMIT_DEG，旧作品逐字不变
      lo: m && Number.isFinite(m.lo) ? m.lo * DEG2RAD : -PIECE_LIMIT_DEG * DEG2RAD,
      hi: m && Number.isFinite(m.hi) ? m.hi * DEG2RAD : PIECE_LIMIT_DEG * DEG2RAD,
      ap: applyMatrix(T, al[0], al[1]),                 // 铆钉在父件系的位置 = apply(T, al)
      jointRest: (m?.pivotOnParent || pa) && parentPoint ? [parentPoint.x, parentPoint.y] : [e.x, e.y],
      com: [0, 0],                                      // 件心即包围盒中心 → 本地重心恒为 (0,0)
      mass: Math.max(1, e.w * e.h),                     // v1 L1029：质量 ≈ 面积
      base: 0, rod: false, rodKind: null, rodSide: null, rodAng: null, rodLen: 0,
    };
  });
  normalizeMass(nodes);
  const map = new Map(nodes.map(p => [p.id, p]));
  for (const p of nodes) p.parent = p.parentId ? map.get(p.parentId) : null;

  // 杆的挂法（交付物3 + #22 身份挂杆）：
  // 无身份标注＝旧规矩逐字不动：主杆=最高的顶层关节（颈），两手杆=其余顶层关节里最左、最右各一根。
  // 有标注：主杆=躯干件（可为字根：绕件心转，正是「主杆管身段」）；手杆=末端臂/手件（大臂→小臂→手取最远端），
  // 手杆因此落到手腕/肘的铆钉上而不是大臂根部。凑不满三根的位置逐槽回落旧规矩。
  // 选杆按「一棵挂载树一副皮影」各算一遍：同一个组装台上摆两副（两个根件）时，第二副也分到自己的撑与袖签。
  const rodFrame = rodDesign || design;
  const roleOf = p => String(byId.get(p.id).role || '').trim();
  // 通用角色结构（character.js）可以把三根杆直接绑到任意零件的任意操纵点上。
  // 绑过就先按绑法定槽（主杆/副杆A/副杆B → main/left/right），没绑的槽仍走下面的旧选杆规矩；
  // 一份绑定都没有＝和改版前逐字同一条路，旧作品与全部探针行为不变。
  // PART 02 §1：绑过的槽按「槽」记账，绝不按「件号」记账。旧写法以 partId 为键，两根杆一旦落在同一件上
  // （同件不同操纵点），后写的顶掉前写的，被顶掉那个槽就悄悄回落到下面的角色关键词/几何分支——
  // 等于用旧人形规矩覆盖了玩家自己钉的杆位，正是本部分要杜绝的那件事。
  const boundPartOf = new Map();          // side → partId（一槽一件；槽与槽之间不再互相顶掉）
  for (const key of ['main', 'subA', 'subB']) {
    const b = rods?.[key];
    const side = sideOfRod(key);
    if (b && side && byId.has(b.partId)) boundPartOf.set(side, b.partId);
  }
  const bindingOf = p => {
    for (const key of ['main', 'subA', 'subB']) {
      const b = rods?.[key];
      if (b && sideOfRod(key) === p.rodSide && b.partId === p.id) return b;
    }
    return null;
  };
  const picks = [];
  const treeOf = root => {
    const t = [];
    const seen = new Set();
    const walk = q => { if (seen.has(q.id)) return; seen.add(q.id); t.push(q); for (const r of nodes) if (r.parentId === q.id) walk(r); };
    walk(root);
    return t;
  };
  const pickTree = tree => {
    const root = tree[0];
    const kids = tree.filter(p => p.parentId === root.id && !p.rigid);   // 刚性融合件不出杆
    const out = [];
    const clash = new Set();                                            // 玩家钉过、却被别的槽占走的槽：宁缺勿抢
    const add = (p, side) => {
      if (!p || out.includes(p) || p.rigid || clash.has(side)) return false;
      if (out.some(q => q.rodSide === side)) return false;               // 一个槽只能有一根杆
      p.rodSide = side;
      out.push(p);
      return true;
    };
    for (const side of ['main', 'left', 'right']) {
      const id = boundPartOf.get(side);                       // 这一槽玩家钉过件号：认钉过的，不认关键词
      const p = id ? tree.find(q => q.id === id) : null;
      if (p) add(p, side);
    }
    // 旧存档里一杆一件没闸，同一件可能被两根杆钉过（新档已在 store.bindRodTo 挡下）。
    // 这种槽不再让关键词/几何去补——补上来的那根会跟着完全不同的零件动，比少一根杆更骗人。
    for (const side of ['main', 'left', 'right']) {
      const id = boundPartOf.get(side);
      if (id && !out.some(q => q.rodSide === side)) { clash.add(side); }
    }
    if (tree.some(p => roleOf(p))) {
      const main = tree.find(p => roleOf(p) === '躯干' && !p.rigid);
      if (main) add(main, 'main');
      const ARM = ['手', '小臂', '大臂'];
      const arms = tree.filter(p => ARM.includes(roleOf(p)) && !p.rigid);
      const under = (q, p) => { for (let r = q.parent; r; r = r.parent) if (r === p) return true; return false; };
      const tips = arms.filter(p => !arms.some(q => q !== p && under(q, p)));
      if (tips.length === 1) {
        const p = tips[0];
        add(p, p.jointRest[0] < root.jointRest[0] ? 'left' : 'right');
      } else if (tips.length > 1) {
        const L = tips.reduce((a, b) => (b.jointRest[0] < a.jointRest[0] ? b : a));
        const R = tips.reduce((a, b) => (b.jointRest[0] > a.jointRest[0] ? b : a));
        add(L, 'left');
        add(R, 'right');
      }
      while (out.length < 3) {
        const free = kids.filter(p => !out.includes(p));
        if (!free.length) break;
        const side = !out.some(p => p.rodSide === 'main') ? 'main'
          : !out.some(p => p.rodSide === 'left') ? 'left' : 'right';
        if (out.some(p => p.rodSide === side)) break;
        const p = side === 'main'
          ? free.reduce((a, b) => (b.jointRest[1] < a.jointRest[1] ? b : a))
          : side === 'left'
            ? free.reduce((a, b) => (b.jointRest[0] < a.jointRest[0] ? b : a))
            : free.reduce((a, b) => (b.jointRest[0] > a.jointRest[0] ? b : a));
        add(p, side);
      }
    } else if (kids.length) {
      for (const side of ['main', 'left', 'right']) {
        if (out.some(p => p.rodSide === side)) continue;
        const free = kids.filter(p => !out.includes(p));
        if (!free.length) break;
        const axis = side === 'main' ? 1 : 0;
        const sign = side === 'right' ? -1 : 1;
        add(free.reduce((a, b) => sign * (b.jointRest[axis] - a.jointRest[axis]) < 0 ? b : a), side);
      }
    }
    // 一棵树上根件都没有活动关节（整件上传的图、或全部刚性融合过）＝不能没人管：主杆钉在根件上
    if (!out.length && !root.rigid) add(root, 'main');
    const order = ['main', 'left', 'right'];
    return out.sort((a, b) => order.indexOf(a.rodSide) - order.indexOf(b.rodSide));
  };
  for (const root of nodes.filter(p => !p.parentId)) {
    const got = pickTree(treeOf(root));
    // 身份在选杆时定下，回放和手势都认这张签，不按运动中把手位置重排。
    got.forEach(p => { p.rodKind = p.rodSide === 'main' ? 'main' : 'hand'; });
    picks.push(...got);
  }
  for (const p of picks) {
    if (p.rod) continue;
    p.rod = true;
    const e = byId.get(p.id);
    const pe = p.parentId ? byId.get(p.parentId) : null;
    const setup = rodSetup({
      com: [e.x, e.y],
      box: getEntityBBox(e),
      parentCom: pe ? [pe.x, pe.y] : null,
    }, rodFrame);
    p.rodAng = setup.rodAng;
    p.rodLen = setup.rodLen;
    // 杆的身份标签：颜色语义（红/青绿/金黄）与操纵点位置随结构一起进 plan，
    // 本阶段只做数据，绘制与「杆根落在操纵点」仍走原几何，接线在第二阶段。
    const b = bindingOf(p);
    p.rodKey = b ? b.key : (p.rodSide === 'main' ? 'main' : p.rodSide === 'left' ? 'subA' : 'subB');
    p.rodColor = b?.color || ROD_SLOTS[p.rodKey]?.color || null;
    p.rodControl = b ? { controlId: b.controlId, lx: b.local.lx, ly: b.local.ly } : null;
    // 固定虚拟杆长：玩家在造影台钉过的长度就是这一根杆的长度，静置启发式让位给它。
    // 杆长只在 buildPlan 落一次，现场/设计/回放三条路都从这里取，所以不可能两头不一样。
    if (b && Number.isFinite(b.length) && b.length > 0) { p.rodBindLen = b.length; p.rodLen = b.length; }
    // 杆根与转心分开：ap 是物理旋转枢轴（stepPhysics/stepFollow 用它转皮子），动不得；
    // rodAp 才是签子真正钉在本件上的那一点。没绑定＝rodAp 与 ap 同值，旧作品一根杆都不改位置。
    p.rodAp = b ? applyMatrix(p.T, b.local.lx, b.local.ly) : p.ap;
  }

  const order = [];
  const seen = new Set();
  const walk = p => { if (seen.has(p.id)) return; seen.add(p.id); order.push(p); for (const q of nodes) if (q.parentId === p.id) walk(q); };
  for (const p of nodes) if (!p.parentId) walk(p);
  for (const p of nodes) walk(p);            // v1 L1661 orderedPieces：父件在前，力矩一层层往下传

  // #23 歪身翻面的“身子”只认躯干标注：无标注不自动歪身翻（旧作品圆扫不得触发结构行为），快捷键/按钮仍可用
  const flipMain = picks.find(p => roleOf(p) === '躯干') || null;

  return { nodes, order, byId: map, design, rodPieces: picks, flipMainId: flipMain ? flipMain.id : null, rodPicks: picks.map(p => p.id) };
}

// v1 L1656 normalizeMass：只比轻重，不比绝对大小
function normalizeMass(nodes) {
  if (!nodes.length) return;
  const mean = nodes.reduce((s, p) => s + p.mass, 0) / nodes.length || 1;
  for (const p of nodes) p.mass = p.mass / mean;
}

// #23 翻面：rig.flip=-1 时整副绕设计中心左右镜像；未翻面这一支与 v1 L1306 逐字同值
const rigMatrix = () => rig.flip === -1
  ? { a: -1, b: 0, c: 0, d: 1, e: rig.tx + 2 * plan.design.center[0], f: rig.ty }
  : { a: 1, b: 0, c: 0, d: 1, e: rig.tx, f: rig.ty };   // v1 L1306

// v1 L1298 pieceMatrix：世界链一律用 angle（含甩尾 lag），父件转好了子件才有位置
function pieceMatrix(p, cache) {
  if (cache.has(p.id)) return cache.get(p.id);
  const d = dyn(p.id);
  const self = mul(p.T, rotAboutRad(p.al[0], p.al[1], d.angle));
  const world = mul(p.parent ? pieceMatrix(p.parent, cache) : rigMatrix(), self);
  cache.set(p.id, world);
  return world;
}
function parentWorld(p, cache) {
  return p.parent ? pieceMatrix(p.parent, cache) : rigMatrix();
}

// —— 进 / 出登台 ——
function makeActor(slot, name, entities, mounts, rodDesign, rods) {
  const p = buildPlan(entities, mounts, rodDesign, rods);
  if (!p) return null;
  const a = {
    slot, name, entities, mounts, plan: p, phys: newPhys(), rods: rods || null,
    rig: { tx: 0, ty: 0, vx: 0, vy: 0 }, bodyDrag: null, physAccum: 0,
  };
  for (const n of p.nodes) {
    a.phys.pieces.set(n.id, {
      theta: 0, omega: 0, angle: 0, lag: 0, lagV: 0,
      zeta: a.phys.params.follow * .006 + .22,
      prevWorldAng: 0, prevOmega: 0, base: 0,
    });
  }
  return a;
}

// 台上几副皮影共用一个「设计框」：把 descriptors 里所有零件的包围盒并起来。
// 这一份和 timeline.js:120 rodDesignOf(track.init.pose) 是同一个算法、同一批零件，
// 所以现场杆与回放杆的 rodAng/rodLen 逐位相等（回放侧函数按要求一字未改，只能让现场对齐它）。
function sharedRodFrame(descriptors) {
  const ents = descriptors.flatMap(d => d.entities || []);
  if ((descriptors || []).length < 2) return null;                 // 只有一副：各算各的，与第一期逐字同路
  const boxes = ents.map(getEntityBBox);
  const x0 = Math.min(...boxes.map(b => b.x0)), x1 = Math.max(...boxes.map(b => b.x1));
  const y0 = Math.min(...boxes.map(b => b.y0)), y1 = Math.max(...boxes.map(b => b.y1));
  return { center: [(x0 + x1) / 2, (y0 + y1) / 2], span: Math.max(x1 - x0, y1 - y0) };
}

// 交付物3：登台选角。descriptors=[{name, entities, mounts, rods}]，最多两副；
// 第二副的零件 id 由调用方（archive.planStaged）预先改名，两副皮影在 store/物理/DOM 里都不撞 id。
// rods＝该副皮影的三杆绑定（character.js 口径），没有就走旧选杆规矩。
export function stageActors(descriptors) {
  const chosen = (descriptors || []).slice(0, MAX_ACTORS);
  const rodFrame = sharedRodFrame(chosen);
  const list = chosen
    .map((d, i) => makeActor(i + 1, d.name || `actor${i + 1}`, d.entities, d.mounts, rodFrame, d.rods))
    .filter(Boolean);
  if (!list.length) return false;
  actors = list;
  pointerOwner.clear();
  lastTouched = null;
  active = true;
  poseSource = 'live';
  useActor(list[0]);          // 模块指针默认对准第一副：单角色时与第一期逐字同一条路
  leaveActor();
  return true;
}

// 挂载树切分：根件（没人挂它）往下走一遍＝一副皮影。图上若有环导致有件进不了任何一棵树，
// 返回 null 让调用方退回「整块组装体算一副」，绝不把零件丢在台下。
function mountTrees(entities, mounts) {
  const byId = new Map(entities.map(e => [e.id, e]));
  const kidsOf = new Map();
  const attached = new Set();
  for (const m of mounts) {
    const e = byId.get(m.childId);
    if (!e) continue;
    attached.add(e.id);
    if (!kidsOf.has(m.parentId)) kidsOf.set(m.parentId, []);
    kidsOf.get(m.parentId).push(e);
  }
  const trees = [];
  const walk = (q, t, seen) => {
    if (seen.has(q.id)) return;
    seen.add(q.id); t.push(q);
    for (const c of kidsOf.get(q.id) || []) walk(c, t, seen);
  };
  for (const root of entities.filter(e => !attached.has(e.id))) {
    const t = [], seen = new Set();
    walk(root, t, seen);
    trees.push({ root, entities: t });
  }
  const covered = trees.reduce((n, t) => n + t.entities.length, 0);
  return covered === entities.length ? trees : null;
}

// 登台（#28 起）：组装台上有两棵挂载树＝两副皮影，各持一套 rig/bodyDrag——
// 「整副平移」必须一副一根撑才谈得上各拖各的；一根杆都分得到的逐树选杆（#27）到这里才算补齐。
// 一棵树（第一期绝大多数场景）或超过两棵（台上限两副）仍整块上台，与第一期逐字同路。
export function enterStage() {
  const rods = activeRodBindings();          // null＝一份绑定都没有：下面逐字走旧路
  const trees = mountTrees(state.entities, state.mounts);
  if (!trees || trees.length < 2 || trees.length > MAX_ACTORS) {
    return stageActors([{ name: state.characterName || 'assembly', entities: state.entities, mounts: state.mounts, rods }]);
  }
  return stageActors(trees.map((t, i) => ({
    name: t.root.name || `第${i + 1}副`,
    entities: t.entities,
    mounts: state.mounts.filter(m => t.entities.some(e => e.id === m.childId)),
    rods,                                     // 跨树时按 partId 认领，挂不上这棵树的绑定自动落空
  })));
}

export function exitStage() {
  active = false;
  actors = [];
  pointerOwner.clear();
  bound = null;
  plan = null;
  phys = newPhys();
  rig = { tx: 0, ty: 0, vx: 0, vy: 0 };
  bodyDrag = null;
  poseSource = 'live';
  physAccum = 0;
  lastTouched = null;
  setStageFraming();
}

export function isStageActive() { return active && actors.length > 0; }
export function usesStagePose() { return active && poseSource === 'live'; }
export function setPoseSource(src) { poseSource = src === 'clip' ? 'clip' : 'live'; }
export function getPoseSource() { return poseSource; }
// 单角色读口（探针在用）：默认第 0 副；多角色请按 slot 取，别指望模块指针
export function physRef(slot = 0) { return actors[slot] ? actors[slot].phys : phys; }
export function planRef(slot = 0) { return actors[slot] ? actors[slot].plan : plan; }

// plan → 杆几何：杆根一律取 rodAp（绑过杆＝操纵点，没绑＝ap，与 ap 同值时逐字回旧口径）。
// 现场、设计、回放三条路共用这一段，杆位不可能两头算岔。
function geomsOfPlan(p) {
  const cache = new Map();
  const I = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const world = q => {
    if (cache.has(q.id)) return cache.get(q.id);
    const w = mul(q.parent ? world(q.parent) : I, q.T);
    cache.set(q.id, w);
    return w;
  };
  return p.rodPicks.map(id => {
    const q = p.byId.get(id);
    const pw = q.parent ? world(q.parent) : I;
    const root = q.rodAp || q.ap;
    const pivot = applyMatrix(pw, root[0], root[1]);
    return {
      pieceId: id, x1: pivot[0], y1: pivot[1],
      x2: pivot[0] + Math.cos(q.rodAng) * q.rodLen, y2: pivot[1] + Math.sin(q.rodAng) * q.rodLen,
      dir: q.rodAng, len: q.rodLen, kind: q.rodKind, side: q.rodSide,
      rodKey: q.rodKey, color: q.rodColor, control: q.rodControl,
      local: q.rodControl ? [q.rodControl.lx, q.rodControl.ly] : null,
    };
  });
}

// #24 道具挂杆用：组装态的设计杆几何——与 liveRodGeom 同一个 buildPlan 选杆算法、θ=0 无抖动静态矩阵。
// 改选杆逻辑只有一处，这里自动同口径（硬约束 2：现场/设计同一框）。
export function designRodGeom() {
  const p = buildPlan(state.entities, state.mounts, null, activeRodBindings());
  if (!p) return { picks: [], geoms: [] };
  return { picks: p.rodPicks, geoms: geomsOfPlan(p) };
}

// 回放/导出侧（timeline.js）用：给一份静置姿势 + 录制那一刻的三杆绑定，回同一套选杆结果。
// 明确绑定的角色在实时演影、回放、出片三条路上必须落到同一根杆的同一个点，否则看着像两根签子。
export function rodGeomFor(entities, mounts, rods, design) {
  const p = buildPlan(entities, mounts, design, rods);
  if (!p) return { picks: [], roots: new Map(), design: null };
  const geoms = geomsOfPlan(p);
  return { picks: p.rodPicks, roots: new Map(geoms.map(g => [g.pieceId, g])), design: p.design };
}

// 这一件属于台上哪一副、那一副的三杆绑定是什么：两副皮影各绑各的，不能拿 store 的缓冲一概而论
export function rodsOfPiece(pieceId) {
  for (const a of actors) if (a.rods && a.plan?.byId.has(pieceId)) return a.rods;
  return null;
}

// —— 抓取 API：只认 pointerId + 画布（stage）坐标；后续手势用合成 pointerId 走同一套 ——

// v1 L1340 rodPointerAngle：指针相对杆根的方位角（在父件系里量；2.0 顶层关节的父链即画布系）。
// 杆根＝绑定的操纵点（rodAp），没绑＝铆钉（ap），两者同值时逐字回旧口径。
// PART C §2：这一句的取点单独抽出来，操纵点的世界位在全文件只有一个算法——
// 抓取、驱动、杆几何、跨区域连线四条路都读它，不可能两头量到不同的点上。
function controlWorld(p, cache) {
  const pw = parentWorld(p, cache || new Map());
  const root = p.rodAp || p.ap;
  return applyMatrix(pw, root[0], root[1]);
}
function rodPointerAngle(p, x, y) {
  const [jx, jy] = controlWorld(p, new Map());
  return Math.atan2(y - jy, x - jx);
}
// PART C §2：整副平移之外，上游关节被位置通道拧动时会顺带把杆子的方位角带走。
// 老口径（v1）默认「父链不转」，want 只减 rodAng；一旦上游真转了，杆头就从指尖边上甩出去。
// 这里量的是父链累计的物理角（世界链用 d.angle，含甩尾），翻面只在 rig 层镜像，不必另算。
function ancestorsAngle(p) {
  let s = 0;
  for (let q = p.parent; q; q = q.parent) { const d = dyn(q.id); if (d) s += d.angle; }
  return s;
}

// v1 L2521 limDeg：单节拧转上限——#22 起每节自带 lo/hi（buildPlan 从 mount 折算），缺省仍 ±PIECE_LIMIT_DEG

// —— 固定杆长签子的上游联动（第三阶段）——
// 一根杆只有「绕操纵点转」这一个自由度，转到玩家设的限位就拧不动了；但手不会因此停住。
// 真戏班子弟是肘、肩跟着补，所以这里把拧不动的那部分余量沿父链往上交给可动关节：
// 每一级最多接住剩余量的一半（近端多吃），接不住就让它停在限位上——
// 处理方式是「有效目标被限制」，绝不是把零件拉长、把铆钉扯断或让皮子弹一下。
const ROD_CHAIN_MAX = 3;        // 最多交给上游三级：再往上就是整副身子，不该被一根袖签拧着走
const ROD_CHAIN_SHARE = .5;     // 每级接住剩余余量的比例

// 上游链条：只收「真的能自己转」的节（刚性融合件没有自己的关节；被攥住的节由本手/别手带着走，另在下面判）。
// 树根（整副的头顶/身子那一件）不收：它的 base 一动就是整副原地打转，那不是袖签该管的事。
function chainOf(p) {
  const out = [];
  for (let q = p.parent; q && out.length < ROD_CHAIN_MAX; q = q.parent) {
    if (!q.rigid && q.parent) out.push(q.id);
  }
  return out;
}

// 把 over（本节拧不动的弧度余量）摊到上游各节的静止位上：同一份 over 每次算出同一个结果，不累加、不打摆
// PART C §2 追加：同一条摊派还接住「沿杆轴推拉」那一截。手指沿杆方向走了多少，操纵点就得跟着走多少——
// 每一级可动关节先用自己的转动去吃（能挪动操纵点的方向＝垂直于「铆钉→操纵点」，所以只有和杆轴不重合的那部分吃得下），
// 逐级吃不完的余量交给整副平移：主杆＝提着整副的那根撑，全给它；副杆只让它带走一部分，免得两根袖签抢着拖全台。
const ROD_PUSH_SHARE = .7;    // 位置通道里每一级最多接住剩余量在该方向上的这个比例
const ROD_BODY_SIDE = .8;     // 这一副只有这一根袖签在提：整副基本跟着走
const ROD_BODY_SHARED = .45;  // 主杆或掌心也在提这副：袖签让位，别三根杆抢着拖全台
const ROD_PUSH_MAX = 52;      // 单拍最多挪这么多 stage 单位：手指再快也不许把皮影弹一下
const ROD_ERR_DEAD = 2;     // 杆长误差死区（stage 单位）：小于这两单位的差异当噪声，不让风吹摆动被当成推拉

function applyRodGive(g, p, push) {
  const cache = new Map();
  clearChainBases(g);
  if (!p) return { x: 0, y: 0 };
  const cw = controlWorld(p, cache);
  const want = new Map();                                 // pieceId → 这一拍要拧到的静止位（弧度）

  // ① 角度通道：本节拧不动的弧度余量沿父链上交（原口径逐字保留）
  let left = (g.wantRaw ?? 0) - (g.desired ?? 0);
  for (const id of (g.chain || [])) {
    if (Math.abs(left) < 1e-4) break;
    const q = plan.byId.get(id);
    const d = q ? dyn(id) : null;
    if (!q || !d || grabOf(id)) continue;                 // 这一节被另一只手（或鼠标）直接攥着：不抢控制权
    const ask = left * ROD_CHAIN_SHARE;
    const got = Math.max(q.lo, Math.min(q.hi, ask));
    if (got * ask <= 0) continue;                         // 单向限位不朝这个方向给：本级不接，留给更上游
    want.set(id, got);
    left -= got;
  }

  // ② 位置通道：沿杆轴那一截推拉，逐级用「转动挪得动操纵点的方向」去吃
  let px = push ? push.x : 0, py = push ? push.y : 0;
  for (const id of (g.chain || [])) {
    if (Math.hypot(px, py) < 1e-3) break;
    const q = plan.byId.get(id);
    const d = q ? dyn(id) : null;
    if (!q || !d || grabOf(id)) continue;
    const pw = parentWorld(q, cache);
    const pivot = applyMatrix(pw, q.ap[0], q.ap[1]);      // 这一节绕着转的铆钉
    const lx = cw[0] - pivot[0], ly = cw[1] - pivot[1];   // 铆钉 → 操纵点
    const l = Math.hypot(lx, ly);
    if (l < 8) continue;                                  // 操纵点几乎压在铆钉上：转它挪不动操纵点
    const tx = -ly / l, ty = lx / l;                      // 这一节正转时操纵点的瞬时运动方向
    const along = px * tx + py * ty;
    if (Math.abs(along) < 1e-4) continue;                 // 这一级只能横着挪：吃不下，留给上级
    const cur = want.get(id) || 0;
    const next = Math.max(q.lo, Math.min(q.hi, cur + along / l * ROD_PUSH_SHARE));
    const got = next - cur;
    if (Math.abs(got) < 1e-6) continue;
    want.set(id, next);
    px -= tx * (got * l); py -= ty * (got * l);           // 这一级吃掉的量从剩余里扣掉
  }
  for (const [id, v] of want) {
    const d = dyn(id);
    if (!d) continue;
    d.base = v;
    g.bases.push(id);
  }

  // ③ 整副平移：转动接不住的那截，由「提着这副皮影」的那只手接着走。
  //    副杆在这一副另有主控（主杆抓着 / 掌心在拖）时明显让位——「一根袖签不该把全台拖走」。
  const solo = p.rodSide === 'main' || (!bodyDrag && ![...phys.grabs.values()].some(v =>
    v !== g && plan.byId.get(v.id) && plan.byId.get(v.id).rodSide === 'main'));
  const w = p.rodSide === 'main' ? 1 : (solo ? ROD_BODY_SIDE : ROD_BODY_SHARED);
  const ask = Math.hypot(px, py);
  let dx = px * w, dy = py * w;
  const m = Math.hypot(dx, dy);
  if (m > ROD_PUSH_MAX) { const s = ROD_PUSH_MAX / m; dx *= s; dy *= s; }
  g.push = { x: dx, y: dy };
  g.pushLeft = Math.max(0, ask - Math.hypot(dx, dy));    // 连整副平移都让开的那截：这一拍没接住的推拉量
  if (m > 1e-4) {
    if (bodyDrag) {                                       // 掌心那一路在拖这副：挪它的基准，目标跟着走，不抢方向盘
      bodyDrag.tx += dx; bodyDrag.ty += dy;
      bodyDrag.txT += dx; bodyDrag.tyT += dy;
    } else { rig.tx += dx; rig.ty += dy; }                // 只有这一根杆提着：整副跟着签子走
  }
  return { x: px - dx, y: py - dy };                      // 交回没吃下的那截（攒进 g.give，下拍接着要）
}

function clearChainBases(g) {
  for (const id of (g && g.bases) || []) {
    const d = dyn(id);
    if (d) d.base = 0;
  }
  if (g && g.bases) g.bases.length = 0;
}

// v1 L2537 startRodGrab 逐字（p 由把手命中决定，见 claimPointer）
// PART C §4：手势手之间加一道硬闸——这一副皮影已经被某只手势手占着，另一只手一根杆都抓不起来。
// 排他只认「手势手」这个身份（合成触点号里编着手别），鼠标接管某一根杆仍是原有口径。
export function startRodGrab(pointerId, pieceId, x, y) {
  const a = actorOfPiece(pieceId);
  if (!a) return false;
  const got = withActor(a, () => {
    if (!plan) return false;
    const p = plan.byId.get(pieceId);
    if (!p || !p.rod) return false;
    if (grabOf(p.id) || phys.grabs.size >= MAX_TOUCH_TOTAL) return false;
    const me = handOf(pointerId);
    if (me !== null) {
      for (const g of phys.grabs.values()) { const o = handOf(g.pid); if (o !== null && o !== me) return false; }
      if (bodyDrag && handOf(bodyDrag.pid) !== null && handOf(bodyDrag.pid) !== me) return false;
    }
    const d = dyn(p.id);
    const fl = rig.flip === -1;
    const ptr = rodPointerAngle(p, x, y);
    const visual = fl ? Math.PI - (p.rodAng + d.theta) : p.rodAng + d.theta;  // 翻面后：屏幕方位角 = π − 物理系角
    const offset = visual - ptr;            // 抓的时候手和杆差多少：以后只跟着这个差走，不跳
    const c0 = controlWorld(p, new Map());  // 这一抓的操纵点世界位：既当增量基准，也当沿杆推拉的记账原点
    phys.grabs.set(pointerId, {
      pid: pointerId, id: p.id, kind: 'rod', offset, flip: fl ? -1 : 1,
      ptrU: ptr,                                          // 指针方位角的连续值（解绕后）：见 updateGrabAt
      desired: Math.max(p.lo, Math.min(p.hi, d.theta)),
      theta: d.theta, omega: 0, prevTheta: d.theta,
      rodLen: p.rodBindLen || p.rodLen,                   // 这一根杆在本次抓取里长度锁死：只许转角与整体平移，不许伸缩
      chain: chainOf(p), bases: [],                       // 本节拧不动时的余量交给上游，松手时按 bases 还原
      prevF: [x, y], prevC: c0,                           // PART C §2：轴向通道吃的是「相对上一拍的增量」，起点必须对齐
      anc0: ancestorsAngle(p), give: 0,                   // PART C §2：父链基准角 + 这一拍没吃完的沿杆意图
      follow: handOf(pointerId) !== null, pay: 0,         // PART C §2：手势那路输入点跟着皮影一起挪，误差不会自愈 → 见 updateGrabAt 的 pay
      lenErr: 0, push: { x: 0, y: 0 }, pushLeft: 0,
    });
    return true;
  });
  if (got) { pointerOwner.set(pointerId, a); lastTouched = a; }
  return got;
}

// v1 L2546 updateGrabAt 逐字（rod 分支；2.0 第一期没有「选关节」的 joint 分支）
// 唯一改动：atan2 的 (−π, π] 是断开的，左手杆 rodAng≈−165° 离 ±180° 只剩 15°，指针往下拖过铆钉正左方
// 那条射线就会瞬移 2π → want 冲进反向钳位、皮子朝反方向甩满。这里把每步扫角规范化到 (−π, π] 再累加，
// 让 ptrU 跟着手连续走；不跨断点时 step≡raw−ptrU，ptrU 与 v1 的 raw 逐位相同。
export function updateGrabAt(pointerId, x, y) {
  const a = actorOfPointer(pointerId);
  if (!a) return false;
  return withActor(a, () => {
    const g = phys.grabs.get(pointerId);
    if (!g) return false;
    const p = plan && plan.byId.get(g.id);
    if (!p) return false;
    const cache = new Map();
    const [jx, jy] = applyMatrix(parentWorld(p, cache), (p.rodAp || p.ap)[0], (p.rodAp || p.ap)[1]);   // 与 rodPointerAngle 同一个杆根世界位
    const MIN_R = 10;                             // 近铆钉守卫（stage 单位）：r 太小时单步扫角可 >180°，解绕会挑错分支
    if (Math.hypot(x - jx, y - jy) >= MIN_R) {
      const raw = Math.atan2(y - jy, x - jx);
      let step = raw - g.ptrU;
      while (step > Math.PI) step -= Math.PI * 2;
      while (step < -Math.PI) step += Math.PI * 2;
      g.ptrU += step;
    }
    // 目标方位角里要扣掉「父链自抓取以来累计转过的量」：位置通道会真的把上游关节拧动，
    // 不扣这一笔，本节照着老公式补角就变成转了两遍，杆头从指尖边上甩出去（v1 假定父链不动才没露馅）。
    const anc = ancestorsAngle(p) - (g.anc0 || 0);
    const want = (g.flip === -1
      ? Math.PI - (g.ptrU + (g.offset || 0)) - p.rodAng      // 镜像里指针逆着走，物理角才顺着走
      : g.ptrU + (g.offset || 0) - p.rodAng) - anc;
    g.wantRaw = want;                                   // 限位前的原始目标：下面的上游联动按「拧不动多少」算
    g.desired = Math.max(p.lo, Math.min(p.hi, want));
    // PART C §2（本轮最高优先级）：径向分量不再作废。
    // 旧口径把手指投影到「以操纵点为圆心、杆长为半径」那个圆上，沿杆方向的推拉全被丢掉——
    // 实测默认装配体里「手指向上抬」这一把有 94%～98% 落在杆轴上（diag-rod-axis.js），等于主输入被整把扔掉，
    // 于是皮影几乎不动，可见杆线只能靠伸缩去追手指。
    // 新口径：杆是一根实体签，长度在统一物理坐标系里恒定；指尖离操纵点多远，签子就该把操纵点拽回多远，
    // 于是杆头天然落回指尖上，而不是把指尖拽到圆上去。
    const r = Math.hypot(x - jx, y - jy);
    const L = g.rodLen || p.rodLen;
    const ux = r >= MIN_R ? (x - jx) / r : 0, uy = r >= MIN_R ? (y - jy) / r : 0;
    if (r >= MIN_R) { g.hx = jx + ux * L; g.hy = jy + uy * L; }
    else { g.hx = jx; g.hy = jy; }
    g.radial = r;                                       // 手到操纵点的实测距离：读数里告诉玩家「够不着」而不是硬拽
    g.lenErr = r - L;                                   // 杆长误差：够不着时按这个量给低干扰反馈（不缩杆、不撒谎）
    // 驱动量取「杆长误差」，但手势那一路要先把已经付掉的账扣干净：
    // 手势层为了让掌心平移不打乱杆角，会把整副走过的位移重新加回指尖（gesture.js driveOne 的 pivotZero 项），
    // 于是这一路的 lenErr 对「皮影被拽动」这件事完全免疫——误差不自愈，下一拍又照原额要一遍，
    // 实测拇指走 84 单位能把整副拖出 113 单位（位移大于输入，物理上不成立）。
    // 所以按通道来源记一笔 pay：只记「位置通道②③这一拍真吃下的沿杆量」，掌心方向盘自己挪的那截不记（那是手带着杆走）。
    // 误差本身就是累积量——接不住下一拍接着要，付够了自然归零；ROD_ERR_DEAD 那道窄死区是为不让风吹摆动被当成推拉。
    const ask0 = g.lenErr - (g.follow ? g.pay : 0);
    const ask = Math.abs(ask0) > ROD_ERR_DEAD ? ask0 : 0;
    g.ask = ask;                                          // 低干扰反馈用：此刻还差这么多没接住
    g.prevF = [x, y]; g.prevC = [jx, jy];
    const notTaken = applyRodGive(g, p, { x: ask * ux, y: ask * uy });
    g.give = notTaken.x * ux + notTaken.y * uy;           // 这一拍连整副平移都没吃下的那截（只作读数）
    if (g.follow && g.kind === 'rod') g.pay += ask - g.give;  // 位置通道付掉的沿杆量：从误差里扣走，不许重复支付
    // 把手要钉在「这一拍推拉之后」的操纵点上：applyRodGive 会真把上游关节拧动（每拍最多吃 ROD_PUSH_MAX），
    // 先算的 hx 就比签子慢整整一截——吃满推拉时偏 52 单位，于是「把手离杆根＝杆长」这条在快推一把时不成立，
    // 玩家看到的就是签子从指尖边上岔出去。cache 必须换新的：父链矩阵已经被这一拍的推拉改过。
    if (r >= MIN_R) {
      const [jx2, jy2] = applyMatrix(parentWorld(p, new Map()), (p.rodAp || p.ap)[0], (p.rodAp || p.ap)[1]);
      g.hx = jx2 + ux * L; g.hy = jy2 + uy * L;
    }
    return true;
  });
}

// 手离开画面又回来（第三阶段）：触点不重抓、姿态不重放，只把「手此刻在哪 ↔ 签子此刻在哪」重新对表。
// offset 用当前 theta 反算，于是这一拍起 desired 就等于当前角度——手从现在的位置接着动，皮影不会瞬移。
export function reanchorGrab(pointerId, x, y) {
  const a = actorOfPointer(pointerId);
  if (!a) return false;
  return withActor(a, () => {
    const g = phys.grabs.get(pointerId);
    if (!g || g.kind !== 'rod') return false;
    const p = plan && plan.byId.get(g.id);
    if (!p) return false;
    const d = dyn(p.id);
    const ptr = rodPointerAngle(p, x, y);
    const visual = rig.flip === -1 ? Math.PI - (p.rodAng + d.theta) : p.rodAng + d.theta;
    g.ptrU = ptr;
    g.offset = visual - ptr;
    g.wantRaw = d.theta;
    g.desired = Math.max(p.lo, Math.min(p.hi, d.theta));
    g.prevF = [x, y]; g.prevC = controlWorld(p, new Map());   // 对表这一拍：轴向增量清零，从现位置接着走
    g.anc0 = ancestorsAngle(p);                                // 父链基准同样重对：这一拍起补角不额外转
    g.give = 0;                                          // 上一拍攒下的沿杆意图作废：手已重新对表，不补旧账
    g.pay = 0;                                           // 记账原点随对表一起清零：重对之后的误差不欠旧账
    g.lenErr = Math.hypot(x - g.prevC[0], y - g.prevC[1]) - (g.rodLen || p.rodLen);
    return true;
  });
}

// v1 L2564 advanceGrabOne 逐字
function advanceGrabOne(g, dt) {
  let target = g.desired;
  const spring = g.kind === 'rod' && phys.params.rodFollow < 1;
  if (spring) {                                         // 两质点弹簧杆：末端先追手（刚度.2~.4、阻尼.85），顶端拖着皮子
    const kTip = .2 + .2 * phys.params.rodFollow;
    if (g.tip === undefined) { g.tip = g.theta; g.tipV = 0; }
    g.tipV = (g.tipV + (g.desired - g.tip) * kTip) * .85;
    g.tip += g.tipV;
    target = g.tip;
  }
  const tau = Math.max(.02, phys.params.tau);
  const k = 1 - Math.exp(-Math.max(.001, dt) / tau);
  g.prevTheta = g.theta;
  g.theta += (target - g.theta) * k;
  g.omega = Math.max(-9, Math.min(9, (g.theta - g.prevTheta) / Math.max(.004, dt)));
  if (!spring && g.kind === 'rod') g.tip = g.theta;     // 跟手度=1：杆子是死的
}
function advanceGrabs(dt) { for (const g of phys.grabs.values()) advanceGrabOne(g, dt); }

// v1 L2583 releaseGrab 逐字（2.0 里姿势不落 store，交还给定步长物理自己荡）
function releaseGrabIn(pointerId) {
  const g = phys.grabs.get(pointerId);
  if (!g) return false;
  const p = plan && plan.byId.get(g.id);
  clearChainBases(g);                                 // 上游借走的静止位一并还回去，否则松手后身子保持被拧着的样子
  phys.grabs.delete(pointerId);
  const d = p ? dyn(p.id) : null;
  if (d) {
    d.theta = d.angle = g.theta;
    d.omega = phys.running ? g.omega : 0;
    if (!phys.running) { d.lag = 0; d.lagV = 0; }
  }
  return true;
}
export function releaseGrab(pointerId) {
  const a = actorOfPointer(pointerId);
  if (!a) return false;
  const got = withActor(a, () => releaseGrabIn(pointerId));
  pointerOwner.delete(pointerId);
  return got;
}

export function releaseAllGrabs() {
  for (const a of actors) {
    withActor(a, () => {
      for (const g of [...phys.grabs.values()]) releaseGrabIn(g.pid);
      bodyDrag = null;
    });
  }
  pointerOwner.clear();
}

// v1 L2597 startBodyDrag：按住皮子本身=整副骨架一起走（这一副，不是全台）
export function startBodyDrag(pointerId, x, y) {
  bodyDrag = { pid: pointerId, x, y, tx: rig.tx, ty: rig.ty, txT: rig.tx, tyT: rig.ty };
  rig.vx = 0; rig.vy = 0;
  if (bound) { pointerOwner.set(pointerId, bound); lastTouched = bound; }
  return true;
}
export function updateBodyDrag(pointerId, x, y) {
  const a = actorOfPointer(pointerId);
  if (!a) return false;
  return withActor(a, () => {
    if (!bodyDrag || bodyDrag.pid !== pointerId) return false;
    bodyDrag.txT = bodyDrag.tx + (x - bodyDrag.x);        // 手到哪，质心的目标就跟到哪：stepLive 把这一变成冲量
    bodyDrag.tyT = bodyDrag.ty + (y - bodyDrag.y);
    return true;
  });
}
export function endBodyDrag(pointerId) {
  const a = actorOfPointer(pointerId);
  if (!a) return false;
  const got = withActor(a, () => {
    if (!bodyDrag || (pointerId !== undefined && bodyDrag.pid !== pointerId)) return false;
    bodyDrag = null;
    return true;
  });
  if (got) pointerOwner.delete(pointerId);
  return got;
}
export function isBodyDragging() { return actors.some(a => !!a.bodyDrag); }

// 手势层入口：导出的 startBodyDrag 吃的是 withActor 内部的模块指针，外部调用时 bound 为 null 会写脏。
// 整副平移必须指定绑到哪个 slot；这副已被鼠标或另一只手拖着时返回 false，下一拍再试。
export function startBodyDragFor(pointerId, slot, x, y) {
  const a = actors.find(v => v.slot === slot);
  if (!a) return false;
  if (a.bodyDrag) return false;
  return withActor(a, () => startBodyDrag(pointerId, x, y));
}

// v1 L2690 claim：先认把手（→抓杆），再认皮子（→整架拖），都不认就什么都不做
// 多角色：把手在全台范围内取最近的一个（两副皮影的杆重叠时也不会抓错人）
export function claimPointer(pointerId, x, y, stagePerCss = 1) {
  const best = bestHandle(x, y, stagePerCss);
  if (best) {
    // 鼠标可接管任意手势杆：真指针落下后，手势下一拍再按原身份补抓。
    const held = withActor(best.actor, () => {
      const g = grabOf(best.geom.pieceId);
      return g && String(g.pid).startsWith('gesture-') ? g.pid : null;
    });
    if (held !== null) releaseGrab(held);
    if (best.actor.phys.grabs.size >= MAX_TOUCH_PER_ACTOR) return null;
    return startRodGrab(pointerId, best.geom.pieceId, x, y) ? { kind: 'rod', pieceId: best.geom.pieceId } : null;
  }
  const hit = hitPiece(x, y);
  if (!hit) return null;
  const held = withActor(hit.actor, () => bodyDrag?.pid ?? null);
  if (held && String(held).startsWith('gesture-')) endBodyDrag(held);
  else if (held) return { kind: 'body', pieceId: hit.pieceId, held: true };
  return withActor(hit.actor, () => startBodyDrag(pointerId, x, y))
    ? { kind: 'body', pieceId: hit.pieceId } : null;
}

// v1 L2656 handleAt：28 CSS px 内最近的那个把手（全台范围）
function bestHandle(x, y, stagePerCss) {
  const rr = HAND_R * (stagePerCss || 1);
  let best = null, bestD = rr * rr;
  for (const a of actors) {
    for (const geom of withActor(a, rodGeoms)) {
      const d = (geom.x2 - x) ** 2 + (geom.y2 - y) ** 2;
      if (d <= bestD) { bestD = d; best = { geom, actor: a }; }
    }
  }
  return best;
}
export function handleAt(x, y, stagePerCss = 1) {
  const best = bestHandle(x, y, stagePerCss);
  return best ? best.geom : null;
}

function hitPiece(x, y) {
  for (let i = actors.length - 1; i >= 0; i--) {    // 后上台的压在上面：反查
    const a = actors[i];
    const pieceId = withActor(a, () => pieceAtPointIn(x, y));
    if (pieceId) return { pieceId, actor: a };
  }
  return null;
}
export function pieceAtPoint(x, y) {
  const hit = hitPiece(x, y);
  return hit ? hit.pieceId : null;
}
function pieceAtPointIn(x, y) {
  if (!plan) return null;
  const poses = stagePoseMapIn();
  for (let i = plan.nodes.length - 1; i >= 0; i--) {    // 后画的压在上面：从清单尾部反查
    const p = plan.nodes[i];
    const pose = poses.get(p.id);
    if (!pose) continue;
    const dx = x - pose.x, dy = y - pose.y;
    const c = Math.cos(-pose.rot * DEG2RAD), s = Math.sin(-pose.rot * DEG2RAD);
    const lx = dx * c - dy * s, ly = dx * s + dy * c;
    if (Math.abs(lx) <= p.w / 2 && Math.abs(ly) <= p.h / 2) return p.id;
  }
  return null;
}

// —— 定步长主循环（v1 simStep 的 advanceGrabs → stepPhysics → stepLive 顺序）——
function stepPhysics(dt) {
  if (!plan || !plan.nodes.length || dt <= 0) return;
  const P = phys.params;
  const g = P.g, damp = P.damp, w0 = P.stiff;            // v1 L1670-1671
  const order = plan.order;
  const kids = Object.fromEntries(plan.nodes.map(p => [p.id, plan.nodes.filter(x => x.parentId === p.id)]));
  const sub = 3, h = Math.min(.02, dt) / sub;            // v1 L1676
  phys.breezePhase += dt;
  // v1 L1679 空气里一直有点微风：两组不同周期的摆荡叠在一起
  const breeze = P.g * .30 * Math.sin(phys.breezePhase * 2 * Math.PI / 3.1)
               + P.g * .16 * Math.sin(phys.breezePhase * 2 * Math.PI / 5.7 + 1.1);
  for (let s = 0; s < sub; s++) {
    const cache = new Map();
    const info = new Map();
    for (const p of order) {                             // 1 · 每件此刻的枢轴、重心、姿态（v1 L1684）
      const pw = parentWorld(p, cache);
      const pivot = applyMatrix(pw, p.ap[0], p.ap[1]);
      const d = dyn(p.id);
      const self = mul(pw, mul(p.T, rotAboutRad(p.al[0], p.al[1], d.theta)));
      const com = applyMatrix(self, p.com[0], p.com[1]);
      const par = p.parentId ? info.get(p.parentId) : null;
      info.set(p.id, {
        pivot, com, chain: pw,
        r: [com[0] - pivot[0], com[1] - pivot[1]],
        theta: (par ? par.theta : 0) + d.theta,
        inertia: 1, tau: 0, alpha: 0, omega: d.omega,
      });
    }
    for (const p of order) {                             // 2 · 力矩：自己的重量 + 下面几节往下拽（v1 L1697）
      const I0 = info.get(p.id);
      const L = Math.max(.5, Math.hypot(I0.r[0], I0.r[1]));
      let inertia = p.mass * L * L;
      for (const c of kids[p.id]) {
        const ci = info.get(c.id);
        const dd = Math.hypot(ci.com[0] - I0.pivot[0], ci.com[1] - I0.pivot[1]);
        inertia += c.mass * dd * dd;
      }
      I0.inertia = inertia;
      if (!p.parentId) { I0.tau = 0; continue; }         // v1 L1707：字根钉在幕布上，不动
      let tau = p.mass * g * I0.r[0];
      for (const c of kids[p.id]) {
        const ci = info.get(c.id);
        tau += c.mass * g * (ci.pivot[0] - I0.pivot[0]);
      }
      if (phys.gust || breeze) tau += -p.mass * (phys.gust + breeze) * I0.r[1];
      I0.tau = tau;
    }
    for (const p of order) {                             // 3 · 角加速度 → 积分（v1 L1716）
      const I0 = info.get(p.id);
      const d = dyn(p.id);
      const held = grabOf(p.id);
      if (held) {                                        // 手捏着的那一节：由手直接带着走
        const prev = I0.omega;
        d.theta = held.theta;
        d.omega = held.omega;
        d.angle = d.theta;
        I0.alpha = (d.omega - prev) / h;                 // 手的加速度 → 下面几节被甩
        I0.omega = d.omega;
        continue;
      }
      if (p.rigid) {                                     // 刚性融合：没有自己的关节运动，角量全冻结、只传递父件的加减速
        d.theta = d.angle = d.omega = d.lag = d.lagV = 0;
        const par0 = p.parentId ? info.get(p.parentId) : null;
        I0.omega = par0 ? par0.omega : 0;
        I0.alpha = par0 ? par0.alpha : 0;
        continue;
      }
      let alpha = 0;
      if (p.parentId) {
        const par = info.get(p.parentId);
        const rp = [I0.pivot[0] - par.pivot[0], I0.pivot[1] - par.pivot[1]];
        const ax = par.alpha * (-rp[1]) - par.omega * par.omega * rp[0];   // 枢轴自己在动 → 惯性力
        alpha += (I0.tau + p.mass * ax * I0.r[1]) / Math.max(1e-6, I0.inertia);
      }
      if (w0 > 0 && (P.mode === 'sway' || !p.parentId)) {                  // 弹簧拉回静止姿势
        alpha += -w0 * w0 * (d.theta - d.base) - .5 * w0 * d.omega;
      }
      alpha -= damp * d.omega;
      I0.alpha = alpha;
      d.omega = Math.max(-9, Math.min(9, d.omega + alpha * h));
      d.theta += d.omega * h;
      if (d.theta > p.hi) { d.theta = p.hi; d.omega = Math.min(0, d.omega); }
      if (d.theta < p.lo) { d.theta = p.lo; d.omega = Math.max(0, d.omega); }
      d.angle = d.theta;
      I0.omega = d.omega;
    }
  }
  phys.gust *= Math.exp(-dt * 2.6);                      // v1 L1746：风会停
  if (Math.abs(phys.gust) < 1) phys.gust = 0;
  flipTiltCheck(dt);
}

// —— #23 表演语法：翻面转身 ——
// 歪身自动翻：主杆件拧转角超 FLIP_TILT 并保持 FLIP_HOLD 秒 → 抬手翻面（松开本副全部抓杆）；
// 迟滞：翻面后须回正到 FLIP_REARM 以内才重新上膛，翻回只认快捷键/按钮（防止侧身来回抽搐）。
const FLIP_TILT = 45 * DEG2RAD, FLIP_HOLD = .6, FLIP_REARM = 20 * DEG2RAD;
function flipTiltCheck(dt) {
  if (phys.flipArm === undefined) phys.flipArm = true;
  if (!plan || !plan.flipMainId) return;
  const d = dyn(plan.flipMainId);
  if (!d) return;
  const tilt = Math.abs(d.theta);
  if (phys.flipArm) {
    if (tilt > FLIP_TILT) phys.flipHold = (phys.flipHold || 0) + dt;
    else if (tilt < FLIP_REARM) phys.flipHold = 0;
    if ((phys.flipHold || 0) >= FLIP_HOLD) {
      phys.flipHold = 0; phys.flipArm = false;
      flipNow();
    }
  } else if (rig.flip !== -1 && tilt < FLIP_REARM) phys.flipArm = true;
}

function flipNow() {                                       // 翻/回两面同一条动作：先松杆，再镜像
  for (const g of [...phys.grabs.values()]) releaseGrabIn(g.pid);
  for (const [pid, own] of pointerOwner) if (own === bound) pointerOwner.delete(pid);
  rig.flip = rig.flip === -1 ? 1 : -1;
}

// 快捷键/按钮入口：slot 是台上序号（与 physRef/flipOf 同一口径），省略时作用于最近操作的那一副
export function toggleFlip(slot) {
  const a = Number.isInteger(slot) ? actors[slot] : (lastTouched || actors[0]);
  if (!a) return null;
  return withActor(a, () => {
    flipNow();
    return rig.flip;
  });
}
export function flipOf(slot = 0) {
  const r = actors[slot] ? actors[slot].rig : rig;
  return r.flip === -1 ? -1 : 1;
}

// v1 L1501 stepFollow 弹性主支：父件一甩，子件落后再追上（2.0 没有「甩」勾选位，fling 分支不移植）
function stepFollow(dt) {
  if (!plan || !plan.nodes.length) return;
  const P = phys.params;
  const h = Math.min(.02, Math.max(.0005, dt));
  const wLag = 1.2 + P.follow * .06;
  const zeta = .22 + P.follow * .006;
  const kParent = P.follow * .0015;
  const vRef = Math.max(1, plan.design.span * 1.2);
  const kSwing = P.swing * .09 / vRef;
  const capSwing = .5 + P.swing * .2;
  const capLag = 60 * DEG2RAD;
  const cache = new Map();
  const info = new Map();
  for (const p of plan.order) {
    const pw = parentWorld(p, cache);
    const pivot = applyMatrix(pw, p.ap[0], p.ap[1]);
    const d = dyn(p.id);
    const ang = (p.parent ? (info.get(p.parent.id)?.ang ?? 0) : 0) + d.theta;
    const omega = (ang - d.prevWorldAng) / h;
    const alpha = (omega - d.prevOmega) / h;
    d.prevWorldAng = ang; d.prevOmega = omega; d.zeta = zeta;
    const self = mul(pw, mul(p.T, rotAboutRad(p.al[0], p.al[1], d.theta)));
    info.set(p.id, { ang, omega, alpha, pivot, com: applyMatrix(self, p.com[0], p.com[1]) });
  }
  for (const p of plan.order) {
    const d = dyn(p.id);
    if (p.rigid) { d.lag = 0; d.lagV = 0; d.angle = 0; continue; }   // 刚性融合：不自荡
    if (grabOf(p.id)) { d.lag = 0; d.lagV = 0; d.angle = d.theta; continue; }
    const I = info.get(p.id);
    const rx = I.com[0] - I.pivot[0], ry = I.com[1] - I.pivot[1];
    const L = Math.max(1e-3, Math.hypot(rx, ry));
    let f = 0;
    if (p.parentId) f += -kParent * (info.get(p.parent.id)?.alpha ?? 0);
    f += (ry * rig.vx - rx * rig.vy) / L * kSwing;        // 整体平移的速度 → 四肢被空气拖在后面
    if (f > capSwing) f = capSwing; else if (f < -capSwing) f = -capSwing;
    const acc = -wLag * wLag * d.lag - 2 * zeta * wLag * d.lagV + f;
    d.lagV += acc * h;
    d.lag += d.lagV * h;
    if (d.lag > capLag) { d.lag = capLag; d.lagV = Math.min(0, d.lagV); }
    if (d.lag < -capLag) { d.lag = -capLag; d.lagV = Math.max(0, d.lagV); }
    d.angle = d.theta + d.lag;
  }
}

// v1 L1448 rigLimits：2.0 全台就一个字，格子=整块幕布。
// 边界分边算：影字静置中心不在幕布中心，取两侧较小值做对称钳制会让空间大的那半边
// 出现「中点隐形墙」（影字偏左 → 右移过不去）。左右/上下各自留量，回弹口径不变。
// PART 01 §4：格子不再写死 1920×1080，改读演影档此刻真实可见的视野（stageView）——
// 影窗卡片比 16:9 横，视野就向两侧撑开，皮影跟着走到看得见的那条幕布边，
// 不再停在旧 viewBox 那道「看得见、走不到」的接缝上。
// PART 01 §1：短边方向再让出一截出画余量。真实皮影演到台口本就半截出画，影窗卡片的圆角框把它裁住，
// 既用满舞台又不会跑进侧边操作台；不给这一截时手刚抬到画面中部，皮影已经顶死在幕布边。
// 0.12 是量出来的：再大就要把影人切掉一大截（用户要的是「走到看见的那条边」，不是「走出画面」），
// 再小就退回旧版「手在动、皮影贴边不动」那一档。
// 纵向只让 0.05：影窗卡片是 2.0 的横条，同一百分比在横着只是「袖口出画一点」，竖着却把整双脚切在卡片下沿
// （实测 0.12×box.h=71 单位≈28 CSS 像素的脚被切掉）。横向照旧、纵向收紧，两轴各自贴自己那条可见边。
const ROOM_MARGIN = .99, ROOM_OVERHANG = .12, ROOM_OVERHANG_Y = .05;
function rigLimits() {
  const v = stageView();
  const { center, box } = plan.design;
  const room = val => Math.max(8, val * ROOM_MARGIN);
  const overX = ROOM_OVERHANG * box.w, overY = ROOM_OVERHANG_Y * box.h;
  return {
    x: { neg: room(center[0] - box.w * .5 - v.x0 + overX), pos: room(v.x0 + v.w - center[0] - box.w * .5 + overX) },
    y: { neg: room(center[1] - box.h * .5 - v.y0 + overY), pos: room(v.y0 + v.h - center[1] - box.h * .5 + overY) },
  };
}

// v1 L1463 stepLive：松手以后整副皮影带着惯性滑一段，四肢被拖在后面
function stepLive(dt) {
  if (poseSource === 'live') {
    const sp = Math.hypot(rig.vx, rig.vy);
    if (sp > 1100) { rig.vx *= 1100 / sp; rig.vy *= 1100 / sp; }
    if (bodyDrag) {
      const ex = bodyDrag.txT - rig.tx, ey = bodyDrag.tyT - rig.ty;
      rig.vx += (ex * 600 - rig.vx * 34) * dt;
      rig.vy += (ey * 600 - rig.vy * 34) * dt;
    }
    rig.tx += rig.vx * dt;
    rig.ty += rig.vy * dt;
    if (!bodyDrag) {
      const decay = Math.exp(-dt * 12);
      rig.vx *= decay; rig.vy *= decay;
      if (Math.abs(rig.vx) < 1) rig.vx = 0;
      if (Math.abs(rig.vy) < 1) rig.vy = 0;
    }
    const lim = rigLimits();                              // 撞到幕布边回弹（×0.25）
    if (!stepLive.pressed) stepLive.pressed = { x: 0, y: 0 };
    const pressed = stepLive.pressed;
    for (const ax of ['x', 'y']) {
      const t = ax === 'x' ? rig.tx : rig.ty, v = ax === 'x' ? rig.vx : rig.vy;
      const side = ax === 'x' ? lim.x : lim.y;
      const over = t > side.pos ? 1 : t < -side.neg ? -1 : 0;
      if (over) {
        const L = over > 0 ? side.pos : side.neg;
        if (v * over > 0) {
          if (!pressed[ax] && Math.abs(v) > 50) {
            pressed[ax] = 1;
            if (ax === 'x') rig.vx = -rig.vx * .25; else rig.vy = -rig.vy * .25;
          } else if (ax === 'x') rig.vx = 0; else rig.vy = 0;
        }
        if (ax === 'x') rig.tx = over * L; else rig.ty = over * L;
      } else if (t < side.pos * .96 && t > -side.neg * .96) pressed[ax] = 0;
    }
  }
  stepFollow(dt);
}

function simStep(dt) {
  phys.clock += dt;
  const run = phys.running;
  if (run && !phys.wasRunning) {                          // 刚从暂停回到运行：从当前画面接着晃，别跳
    for (const p of plan.nodes) { const d = dyn(p.id); d.theta = d.angle; d.omega = 0; }
  }
  phys.wasRunning = run;
  if (phys.grabs.size) {
    advanceGrabs(dt);
    if (!run) for (const g of phys.grabs.values()) {      // 没开重力：这一下就是纯摆姿势
      const d = dyn(g.id);
      if (d) { d.theta = d.angle = g.theta; d.lag = 0; d.lagV = 0; }
    }
  }
  if (run) stepPhysics(dt);
  stepLive(dt);
}

// 每帧调用：墙钟零头攒进累加器，凑满一格走一格；超过一格的欠账直接丢掉，不追帧
// 多角色：每副皮影各攒各的格时钟（physAccum 存在角色上），一帧内各走各的，互不借对方的步子
export function pumpFrame(wallDt) {
  if (!active || !actors.length) return 0;
  let total = 0;
  for (const a of actors) {
    total += withActor(a, () => {
      physAccum += Math.min(MAX_FRAME_DT, Math.max(0, wallDt));
      let steps = 0;
      while (physAccum >= FIXED_DT && steps < MAX_SUBSTEPS) {
        simStep(FIXED_DT);
        physAccum -= FIXED_DT;
        steps++;
      }
      if (physAccum > FIXED_DT) physAccum = 0;
      return steps;
    });
  }
  return total;
}

// —— 交给渲染层 ——
function stagePoseMapIn() {                              // Map<entityId, {x, y, rot(度), flip?}>：当前绑定角色那一副
  const out = new Map();
  if (!plan) return out;
  const cache = new Map();
  const flipped = rig.flip === -1;
  for (const p of plan.order) {
    const w = pieceMatrix(p, cache);
    // 镜像世界 2x2 = M·R(θ)：位置取镜像后的 e/f，θ 仍还物理系角（atan2(b,−a)），flip 标记交给渲染层补 scale(-1 1)
    out.set(p.id, flipped
      ? { x: w.e, y: w.f, rot: Math.atan2(w.b, -w.a) / DEG2RAD, flip: -1 }
      : { x: w.e, y: w.f, rot: Math.atan2(w.b, w.a) / DEG2RAD });
  }
  return out;
}
export function stagePoseMap() {
  const out = new Map();
  for (const a of actors) for (const [id, pose] of withActor(a, stagePoseMapIn)) out.set(id, pose);
  return out;
}

// liveRodGeom（交付物3）：杆根=绑定操纵点的世界位（没绑＝挂载树铆钉），杆头=杆根+杆长×方向角（v1 L1329 rodWorld 的实时版）。
// 方向角在「世界系」里加：2.0 的 rodAng 由 rodSetup 用世界坐标算出，回放管线 timeline.js 也是这么画的，
// 现场和回放必须同一套口径；v1 之所以套 parentWorld，是因为它的 rodAng 本来就存在父件系里。
function rodGeoms() {
  if (!plan) return [];
  const out = [];
  const cache = new Map();
  for (const p of plan.rodPieces) {
    const d = dyn(p.id);
    const pw = parentWorld(p, cache);
    const root = p.rodAp || p.ap;                      // 与 geomsOfPlan 同一个杆根：绑过杆＝操纵点，没绑＝逐字回旧口径
    const pivot = applyMatrix(pw, root[0], root[1]);
    // PART C §2：杆头的世界方位角必须把「父链这一路转过的量」算进来。老公式只有 rodAng + 本节角，
    // 身子一晃（或上游替这根杆接推拉而转过去）时，杆根跟着零件走了、杆的角度却没跟，
    // 于是签子从操纵点上岔出去——玩家看到的就是「杆子和手的连接关系不对」。
    let dir = p.rodAng + ancestorsAngle(p) + d.angle + flowOffset(phys.clock, 'rod:' + p.id, 1) * DEG2RAD;   // 杆头像真签子一样被气流吹得微微晃
    const g = grabOf(p.id);
    if (g && g.kind === 'rod' && g.tip !== undefined) dir += g.tip - g.theta;            // 两质点杆：把手走在前头
    if (rig.flip === -1) dir = Math.PI - dir;      // #23 翻面：杆几何直接交屏幕系坐标，把手命中/绘制自动换边
    const len = p.rodLen;
    out.push({
      pieceId: p.id, x1: pivot[0], y1: pivot[1],
      x2: pivot[0] + Math.cos(dir) * len, y2: pivot[1] + Math.sin(dir) * len,
      dir, len, radius: HAND_R, kind: p.rodKind, side: p.rodSide,
      slot: bound ? bound.slot : 1,          // PART 03 §5：两副同名零件时，跨区域连线要靠这个分家
      rodKey: p.rodKey, color: p.rodColor, control: p.rodControl,
      local: p.rodControl ? [p.rodControl.lx, p.rodControl.ly] : null,
    });
  }
  return out;
}
export function liveRodGeom() {
  const out = [];
  for (const a of actors) out.push(...withActor(a, rodGeoms));
  return out;
}

// 登台取景用整副皮影的轮廓和真实杆端，只改变整副平移与可见视野。
function actorFraming(actor) {
  const poses = stagePoseMapIn();
  const boxes = actor.entities.map(entity => getEntityBBox({ ...entity, ...poses.get(entity.id) }));
  const rods = rodGeoms();
  const x = [...boxes.flatMap(box => [box.x0, box.x1]), ...rods.flatMap(rod => [rod.x1, rod.x2])];
  const y = [...boxes.flatMap(box => [box.y0, box.y1]), ...rods.flatMap(rod => [rod.y1, rod.y2])];
  return {
    left: Math.min(...x), right: Math.max(...x), top: Math.min(...y), bottom: Math.max(...y),
    centerX: (Math.min(...boxes.map(box => box.x0)) + Math.max(...boxes.map(box => box.x1))) / 2,
    centerY: (Math.min(...boxes.map(box => box.y0)) + Math.max(...boxes.map(box => box.y1))) / 2,
  };
}

export function positionStageActors({ reset = false } = {}) {
  if (reset && actors.length) stageActors(actors);
  const { w, h } = designView();
  const padding = 64;
  const frames = actors.map(actor => withActor(actor, () => actorFraming(actor)));
  const laneWidth = Math.max(w / (actors.length || 1), ...frames.map(frame => frame.right - frame.left + 2 * padding));
  const stageHeight = Math.max(h, ...frames.map(frame => frame.bottom - frame.top + 2 * padding));
  const leftEdge = (w - laneWidth * actors.length) / 2;
  const topEdge = (h - stageHeight) / 2;
  const clamp = (desired, low, high) => Math.min(high, Math.max(low, desired));
  frames.forEach((frame, index) => {
    const left = leftEdge + laneWidth * index;
    const actor = actors[index];
    actor.rig.tx += clamp(left + laneWidth / 2 - frame.centerX,
      left + padding - frame.left, left + laneWidth - padding - frame.right);
    actor.rig.ty += clamp(h / 2 - frame.centerY,
      topEdge + padding - frame.top, topEdge + stageHeight - padding - frame.bottom);
  });
  setStageFraming(laneWidth * actors.length, stageHeight);
  syncStageView(true);
}

// —— 探针 / 调参接口 ——
// 跟手度存在 PARAMS 上、所有角色共用（第一期就是这个口径）：两副皮影的弹簧档位始终一致
export function setRodFollow(v) {
  const n = Number(v);
  if (Number.isFinite(n)) phys.params.rodFollow = Math.max(0, Math.min(1, n));
  return phys.params.rodFollow;
}
export function getRodFollow() { return phys.params.rodFollow; }
export function setRunning(on) {
  if (actors.length) for (const a of actors) a.phys.running = !!on;
  else phys.running = !!on;
}
export function isRunning() { return actors.length ? actors[0].phys.running : phys.running; }
export function pieceState(id) {
  const a = actorOfPiece(id);
  return a ? a.phys.pieces.get(id) || null : null;
}
export function grabsInfo() {
  const out = [];
  for (const a of actors) {
    for (const g of withActor(a, () => [...phys.grabs.values()])) {
      out.push({
        pid: g.pid, id: g.id, kind: g.kind,
        theta: g.theta, omega: g.omega, desired: g.desired, wantRaw: g.wantRaw, tip: g.tip,
        rodLen: g.rodLen, hx: g.hx, hy: g.hy, radial: g.radial, chain: (g.bases || []).slice(),
        lenErr: g.lenErr, give: g.give, push: g.push && { ...g.push }, pushLeft: g.pushLeft,
        ask: g.ask, pay: g.pay, follow: g.follow,
      });
    }
  }
  return out;
}
// PART C §2 探针读数：整副在幕布里还能往哪边走多少（可达范围＝杆的可达范围的一部分，验收要拿它分清「到边了」和「接不住」）
export function rigRoomInfo() {
  const a = actors[0];
  if (!a || !a.plan) return null;
  return withActor(a, () => { const l = rigLimits(); return { tx: rig.tx, ty: rig.ty, x: { ...l.x }, y: { ...l.y } }; });
}

// PART I §3 的水平映射取证读数：这一副皮影「设计中心 + 当前整副平移」各自是多少舞台单位。
// rig.tx 只是相对设计中心的平移量，两者差一个 center——探针要的是「皮影主体中心那一列」，
// 所以一次把 center 与 tx 都交出去，读数不必去摸 plan 的内部结构。产品自己不读它。
export function bodyPoseInfo(slot) {
  const a = actors.find(v => v.slot === slot) || actors[0];
  if (!a || !a.plan) return null;
  return withActor(a, () => ({ tx: rig.tx, ty: rig.ty, center: [plan.design.center[0], plan.design.center[1]] }));
}

export function rigInfo() {
  const a = actors[0];
  return a ? { ...a.rig, bodyDrag: !!a.bodyDrag } : { ...rig, bodyDrag: !!bodyDrag };
}

// 读数：现在离静置字形最远的那一节偏了多少度（v1 shapeMaxDev 的等价物）
function maxDevDegIn() {
  if (!plan) return 0;
  const dev = new Map();
  let worst = 0;
  for (const p of plan.order) {
    const d = (p.parentId ? (dev.get(p.parentId) || 0) : 0) + dyn(p.id).angle;
    dev.set(p.id, d);
    worst = Math.max(worst, Math.abs(d));
  }
  return worst / DEG2RAD;
}
export function maxDevDeg() {
  let worst = 0;
  for (const a of actors) worst = Math.max(worst, withActor(a, maxDevDegIn));
  return worst;
}

// 台上角色清单（只读）：探针与选角界面用它确认「这一副有几根杆、被抓了几个触点」
export function stagedActors() {
  return actors.map(a => ({
    slot: a.slot, name: a.name,
    pieces: a.plan.byId.size,
    pieceIds: [...a.plan.byId.keys()],
    rodPieceIds: a.plan.rodPieces.map(p => p.id),
    rodKinds: a.plan.rodPieces.map(p => ({ id: p.id, kind: p.rodKind, side: p.rodSide })),
    grabs: a.phys.grabs.size,
    bodyDragging: !!a.bodyDrag,
    maxDevDeg: withActor(a, maxDevDegIn),
    rig: { ...a.rig },
  }));
}
export const HAND_RADIUS_CSS = HAND_R;
