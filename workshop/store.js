// 状态管理中心：state 是唯一真相，所有修改走 dispatch，渲染由订阅者驱动
// 数据模型见 math-utils.js 头部约定；此处只存数据，不碰 DOM。
// state 是「当前正在编辑的那一副」的活动缓冲：零件/挂法在 entities+mounts，
// 角色身份与三杆绑定在 characterId/rods——一份角色实例的完整创作数据 = 这两半之和。
import { createHumanPreset } from './parts-catalog.js';
import { HUMAN_ROSTER } from './human-catalog.js';
import { rotatePoint, anchorWorld } from './math-utils.js';
import {
  emptyRods, bindRod as bindRodOf, unbindRod as unbindRodOf, assemblyFromCharacter, characterFromAssembly,
  addControl as addControlOf, removeControl as removeControlOf, mergeControls, newCharacterId, ROD_KEYS, ROD_SLOTS,
} from './character.js';
import { inspectAssembly } from './assembly-structure.js';

// 出厂默认上台的那一副＝分件包里标了 default 的人形（角色身份只写在数据文件里，逻辑码不认识名字）。
const initialPreset = createHumanPreset(HUMAN_ROSTER.find(r => r.default).id);
const initialAssembly = assemblyFromCharacter(initialPreset);

const freshRods = () => emptyRods();

// —— PART K §2：布景道具 ——
// 布景不是身体部件：不进 entities/mounts（那是「这一副影人」的构成），不参与三杆，不占登台名额，
// 也不跟着手势走。它自成一格 state.scene，只描述「台面上摆着什么、摆在皮影前面还是后面」。
export const SCENE_LAYERS = [{ id: 'back', name: '后景' }, { id: 'front', name: '前景' }];
export const freshScene = () => ({ backdrop: 'plain', editing: false, sel: null, items: [] });

// 造影台的三个编辑态：只切「画布上能改什么、面板里给哪叠卡」，不动零件数据本身，所以不进撤销栈。
export const EDIT_MODES = {
  parts: { key: 'parts', name: '拼装零件', hint: '拖零件、摆位置、把铆钉吸到别的件上' },
  joints: { key: 'joints', name: '设置关节', hint: '点关节标记换转轴、开关可动、设限位' },
  rods: { key: 'rods', name: '布置操纵杆', hint: '点操纵点给三根杆落位，或先在件上加自定义点' },
};

export const state = {
  canvas: { w: 1920, h: 1080 },
  ...initialAssembly,
  selectedId: initialPreset.rootId,
  mode: 'assemble',                       // 'assemble'=组装台（可编辑）；'stage'=登台表演（只演不改）
  editMode: 'parts',                      // 'parts' | 'joints' | 'rods'：造影台的编辑态（仅组装台有意义）
  rodSlot: 'main',                        // 布杆态当前在布置哪一根杆
  addControlOn: false,                    // 布杆态的「点一下加操纵点」开关
  autoSnap: true,
  connectionTool: null,
  inspectBeforeStage: false,
  characterId: null,                      // null＝还没命名过，登台按旧选杆规矩走
  characterName: initialPreset.name,
  rootId: initialPreset.rootId,
  rods: initialPreset.rods,
  scene: freshScene(),
};

export const isStage = () => state.mode === 'stage';
const num = v => (Number.isFinite(v) ? v : 0);
export const isEditMode = key => state.mode !== 'stage' && state.editMode === key;
export const assemblyIssues = () => inspectAssembly(state.entities, state.mounts, state.rootId);

export const isCustomAnchor = a => !!a && (a.custom || /^free-\d+$/.test(a.id));
const validPoint = point => !!point && [point.lx, point.ly].every(Number.isFinite);
function createAnchor(part, point) {
  let n = 1;
  while (part.anchors.some(a => a.id === `free-${n}`)) n++;
  const anchor = { id: `free-${n}`, label: `连接点 ${n}`, custom: true, ...point };
  part.anchors.push(anchor);
  return anchor;
}
function connects(m, id, anchorId) {
  return (m.parentId === id && (anchorId == null || m.parentAnchorId === anchorId))
    || (m.childId === id && (anchorId == null || m.childAnchorId === anchorId));
}
export function canMount(s, parentId, childId) {
  if (childId === s.rootId || !s.entities.some(e => e.id === parentId) || !s.entities.some(e => e.id === childId)) return false;
  const seen = new Set([childId]);
  for (let cursor = parentId; cursor; cursor = s.mounts.find(m => m.childId === cursor)?.parentId) {
    if (seen.has(cursor)) return false;
    seen.add(cursor);
  }
  return true;
}

function bindMainAtCenter(s, partId, length) {
  bindRodOf(s, 'main', { partId, controlId: `${partId}@center`, length });
}

function reverseRootPath(s, partId) {
  const incoming = new Map(s.mounts.map(m => [m.childId, m]));
  const parts = new Map(s.entities.map(e => [e.id, e]));
  const path = [];
  const seen = new Set([partId]);
  for (let m = incoming.get(partId); m; m = incoming.get(m.parentId)) {
    if (seen.has(m.parentId) || !parts.has(m.parentId)) return false;
    seen.add(m.parentId);
    path.push(m);
  }
  // 先按旧的父子顺序还原固定件的可见位姿，再反向计算静置变换。
  for (const m of [...path].reverse()) {
    if (!m.rigid || !m.rel) continue;
    const parent = parts.get(m.parentId), child = parts.get(m.childId);
    const [dx, dy] = rotatePoint(m.rel.lx, m.rel.ly, parent.rot);
    Object.assign(child, { x: parent.x + dx, y: parent.y + dy, rot: parent.rot + m.rel.lrot });
  }
  for (const m of path) {
    [m.parentId, m.childId] = [m.childId, m.parentId];
    [m.parentAnchorId, m.childAnchorId] = [m.childAnchorId, m.parentAnchorId];
    m.free = true;
    // 接点保持在原件上，转轴也仍在原来的世界位置。限位角随父子方向反转。
    if (m.pivotOnParent) delete m.pivotOnParent; else m.pivotOnParent = true;
    const { lo, hi } = m;
    if (Number.isFinite(hi)) m.lo = -hi; else delete m.lo;
    if (Number.isFinite(lo)) m.hi = -lo; else delete m.hi;
    if (m.rigid) {
      const parent = parts.get(m.parentId), child = parts.get(m.childId);
      const [lx, ly] = rotatePoint(child.x - parent.x, child.y - parent.y, -parent.rot);
      m.rel = { lx, ly, lrot: child.rot - parent.rot };
    }
  }
  return true;
}

function reshape(s, e, sx, sy) {
  const scale = p => { p.lx *= sx; p.ly *= sy; };
  e.anchors.forEach(scale);
  s.controls.filter(c => c.partId === e.id).forEach(scale);
  for (const b of Object.values(s.rods)) if (b?.partId === e.id) scale(b.local);
  for (const m of s.mounts) if (connects(m, e.id)) m.free = true;
}

// 零件被删掉后，钉在它上面的杆绑定就是悬空引用：留着会让下一次登台把杆挂到不存在的件上。
// 自定义操纵点同一条命：点没了两根杆往哪儿落？删件时一起清。
function pruneRods(s) {
  if (!s.rods) return;
  for (const key of Object.keys(s.rods)) {
    const b = s.rods[key];
    if (b && !s.entities.some(e => e.id === b.partId)) s.rods[key] = null;
  }
  if (s.rootId && !s.entities.some(e => e.id === s.rootId)) {
    s.rootId = s.entities.find(e => !s.mounts.some(m => m.childId === e.id))?.id ?? null;
  }
  if (s.controls) {
    const alive = new Set(s.entities.map(e => e.id));
    s.controls = s.controls.filter(c => alive.has(c.partId));
  }
  for (const key of ROD_KEYS) {
    const b = s.rods[key];
    const part = b && s.entities.find(e => e.id === b.partId);
    if (!part || !b.controlId) continue;
    const known = b.controlId === `${part.id}@center`
      || (part.anchors || []).some(a => b.controlId === `${part.id}@${a.id}`)
      || (s.controls || []).some(c => c.id === b.controlId);
    if (!known) s.rods[key] = null;                 // 操纵点被删了＝卸杆：不许把杆交给一个不存在的坐标
  }
}

const reducers = {
  select(s, { id }) {
    s.selectedId = id;
    if (s.connectionTool && id !== (s.connectionTool.childId ?? s.connectionTool.partId)) s.connectionTool = null;
    // PART J §1：这里原来有一句「布杆态选中了非主体件就把人从主杆挪到副杆 A」的静默改槽。
    //   槽位在背后偷偷跳，面板上那枚小圆点又小到看不出是谁——正是「无论选哪根杆，点画布都像只改了主杆」的来源。
    //   现在这根杆由人说了算（点卡片、拖杆根、setRodSlot）；钉错了由 bindRodTo 的闸门挡回来并说一句人话。
  },
  setMode(s, { mode }) {
    s.mode = mode === 'stage' ? 'stage' : 'assemble';
  },
  startBlank(s) {
    s.entities = [];
    s.mounts = [];
    s.controls = [];
    s.rods = freshRods();
    s.rootId = s.selectedId = s.characterId = null;
    s.characterName = '';
    s.inspectBeforeStage = false;
    s.connectionTool = null;
    reducers.setEditMode(s, { editMode: 'parts' });
  },
  addEntity(s, { entity, asRoot }) {
    s.entities.push(entity);
    if (asRoot || !s.rootId) reducers.setRootPart(s, { partId: entity.id });
    s.selectedId = entity.id;
    s.connectionTool = null;
  },
  duplicatePart(s, { id }) {
    const original = s.entities.find(e => e.id === id);
    if (!original) return false;
    const copy = { ...structuredClone(original), id: `piece-${newCharacterId()}`, name: `${original.name} · 副本`,
      x: original.x + 32, y: original.y + 32 };
    s.entities.splice(s.entities.indexOf(original) + 1, 0, copy);
    for (const control of s.controls.filter(c => c.partId === id)) {
      s.controls.push({ ...control, partId: copy.id, id: `${copy.id}@${control.id.split('@').at(-1)}` });
    }
    s.selectedId = copy.id;
    s.connectionTool = null;
  },
  mirrorPart(s, { id }) {
    const e = s.entities.find(x => x.id === id);
    if (!e) return false;
    e.mirrored = !e.mirrored;
    reshape(s, e, -1, 1);
  },
  // PART 04 §2：基础图形的改色与改透明度。只碰这一件自己的 paint 字段，位姿/铆钉一律不动，
  //   所以撤销栈里它是一步、存档里它跟着 parts 走（characterFromAssembly 是整件克隆）。
  //   正式素材（带 src 的图）不给改色：任务书要求「不默认改变已有原创精怪素材的原始配色」。
  setPartStyle(s, { id, fill, opacity }) {
    const e = s.entities.find(x => x.id === id);
    if (!e || !e.shape) return false;
    if (fill !== undefined && !/^#[0-9a-f]{3,8}$/i.test(String(fill))) return false;
    const o = opacity === undefined ? null : Number(opacity);
    if (o !== null && (!Number.isFinite(o) || o < 0 || o > 1)) return false;
    if (fill !== undefined) e.fill = String(fill);
    if (o !== null) e.opacity = Math.round(o * 100) / 100;
  },
  orderPart(s, { id, step }) {
    const at = s.entities.findIndex(e => e.id === id);
    const to = at + Math.sign(step);
    if (at < 0 || to < 0 || to >= s.entities.length || to === at) return false;
    const [e] = s.entities.splice(at, 1);
    s.entities.splice(to, 0, e);
  },
  setAutoSnap(s, { on }) { s.autoSnap = !!on; },
  setConnectionTool(s, { tool }) { s.connectionTool = tool; },
  showAssemblyCheck(s) { s.inspectBeforeStage = true; },
  setPose(s, action) {
    const e = s.entities.find(x => x.id === action.id);
    if (!e) return;
    const { id, patch, ...rest } = action;
    const p = patch ?? rest;
    // 缩放件体时关节按比例走：边沿铆钉（如自定义件的 edge-*）不许和脱边
    if ((p.w && p.w !== e.w) || (p.h && p.h !== e.h)) reshape(s, e, (p.w || e.w) / e.w, (p.h || e.h) / e.h);
    Object.assign(e, p);
  },
  transformParts(s, { poses, snap }) {
    for (const [id, patch] of poses) reducers.setPose(s, { id, patch });
    if (snap) reducers.mount(s, snap);
  },
  mount(s, { childId, childAnchorId, parentId, parentAnchorId, weld }) {
    if (!canMount(s, parentId, childId)) return false;
    s.mounts = s.mounts.filter(m => m.childId !== childId);
    s.mounts.push({ childId, childAnchorId, parentId, parentAnchorId });
    // 面板上「挂上并设为可动」＝当场焊住：子铆钉立刻贴到父铆钉，不许留一块看着没连上的皮子。
    // 拖拽吸附那条路自己摆好了位姿，不传 weld，行为逐字不变。
    if (weld) reducers.moveJoint(s, { childId, anchorId: childAnchorId, owner: 'child' });
  },
  unmount(s, { childId }) {
    s.mounts = s.mounts.filter(m => m.childId !== childId);
  },
  // #23 换头：一步抽旧补新——旧头连同挂接拆掉，新头按调用方算好的位姿顶上、挂回父件原铆钉。
  // 合成一个 action 是为了一次 Ctrl+Z 回整个换头，而不是拖出半截脖子。
  swapHead(s, { oldId, entity, mount: nm }) {
    if (!s.entities.some(e => e.id === oldId)) return;
    s.entities = s.entities.filter(e => e.id !== oldId);
    s.mounts = s.mounts.filter(m => m.parentId !== oldId && m.childId !== oldId);
    s.entities.push(entity);
    if (nm) s.mounts.push(nm);
    pruneRods(s);
    s.selectedId = entity.id;
  },
  removeEntity(s, { id }) {
    const wasRoot = s.rootId === id;
    const mainLength = s.rods.main?.length;
    s.entities = s.entities.filter(e => e.id !== id);
    s.mounts = s.mounts.filter(m => m.parentId !== id && m.childId !== id);
    pruneRods(s);
    if (s.selectedId === id) s.selectedId = s.entities[0]?.id ?? null;
    if (wasRoot && s.rootId) {
      for (const key of ['subA', 'subB']) if (s.rods[key]?.partId === s.rootId) s.rods[key] = null;
      bindMainAtCenter(s, s.rootId, mainLength);
    }
    if (s.connectionTool?.childId === id || s.connectionTool?.parentId === id || s.connectionTool?.partId === id) s.connectionTool = null;
  },
  // #24 道具挂杆：一步就位姿+刚性融合挂接（rel 口径与 deleteJoint 逐字同式），
  // 合成一个 action 是为了「挂道具」整步可撤，而不是撤出半截桨。
  propMount(s, { childId, x, y, rot, mount: nm }) {
    const c = s.entities.find(e => e.id === childId);
    const p = s.entities.find(e => e.id === nm.parentId);
    if (!c || !p || !canMount(s, nm.parentId, childId)) return false;
    c.x = x; c.y = y; c.rot = rot;
    s.mounts = s.mounts.filter(m => m.childId !== childId);
    const [lx, ly] = rotatePoint(c.x - p.x, c.y - p.y, -p.rot);
    s.mounts.push({ ...nm, rigid: true, rel: { lx, ly, lrot: c.rot - p.rot } });
    s.selectedId = childId;
  },
  // —— 关节编辑：删关节=零件保留、铆钉改固定（刚性融合随父件一体运动）；解挂才是移除零件 ——
  deleteJoint(s, { childId }) {
    const m = s.mounts.find(x => x.childId === childId && !x.rigid);
    if (!m) return;
    const c = s.entities.find(e => e.id === m.childId);
    const p = s.entities.find(e => e.id === m.parentId);
    if (!c || !p) return;
    // rel 记在「父件静置系」里：融合那一刻子件中心相对父件中心的位置 + 角度差，渲染/物理都由它推导
    const [lx, ly] = rotatePoint(c.x - p.x, c.y - p.y, -p.rot);
    m.rigid = true;
    m.rel = { lx, ly, lrot: c.rot - p.rot };
  },
  restoreJoint(s, { childId }) {
    const m = s.mounts.find(x => x.childId === childId && x.rigid);
    if (!m) return;
    const c = s.entities.find(e => e.id === m.childId);
    const p = s.entities.find(e => e.id === m.parentId);
    if (!c || !p) return;
    // 先按 rel 回到画面正在显示的位置，再把子铆钉贴回父铆钉：恢复活动、外观零跳
    if (m.rel) {
      const [ox, oy] = rotatePoint(m.rel.lx, m.rel.ly, p.rot);
      c.x = p.x + ox; c.y = p.y + oy; c.rot = p.rot + m.rel.lrot;
    }
    const pa = p.anchors.find(a => a.id === m.parentAnchorId);
    const ca = c.anchors.find(a => a.id === m.childAnchorId);
    if (pa && ca && !m.free) {
      const pw = anchorWorld(p, pa);
      const [dx, dy] = rotatePoint(ca.lx, ca.ly, c.rot);
      c.x = pw.x - dx; c.y = pw.y - dy;
    }
    delete m.rigid;
    delete m.rel;
  },
  addAnchor(s, { id, lx, ly }) {
    const e = s.entities.find(x => x.id === id);
    if (!e || !validPoint({ lx, ly })) return false;
    createAnchor(e, { lx, ly });
  },
  moveAnchor(s, { id, anchorId, lx, ly }) {
    const a = s.entities.find(e => e.id === id)?.anchors.find(point => point.id === anchorId);
    // PART 03 §5：出厂铆钉也能挪。以前只准动自加的点（isCustomAnchor），于是预设件的关节位置一改就被拦下，
    // 用户只能再补一颗新点、看着两颗点谁也不服谁。现在改哪颗都真改，仍要落在这件的范围内。
    if (!a || !validPoint({ lx, ly })) return false;
    Object.assign(a, { lx, ly });
    for (const m of s.mounts) if (connects(m, id, anchorId)) m.free = true;
    for (const b of Object.values(s.rods)) if (b?.controlId === `${id}@${anchorId}`) b.local = { lx, ly };
  },
  removeAnchor(s, { id, anchorId }) {
    const e = s.entities.find(part => part.id === id);
    const a = e?.anchors.find(point => point.id === anchorId);
    if (!a) return false;
    // 只剩一颗铆钉的件不能摘空：摘了它这件就再也挂不住任何父件，界面上还会留下一块谁也连不了的孤岛。
    if (e.anchors.length <= 1) return false;
    e.anchors = e.anchors.filter(point => point.id !== anchorId);
    s.mounts = s.mounts.filter(m => !connects(m, id, anchorId));
    pruneRods(s);
  },
  placeJointPivot(s, { childId, lx, ly }) {
    const m = s.mounts.find(link => link.childId === childId);
    const child = s.entities.find(part => part.id === childId);
    if (!m || !child || !validPoint({ lx, ly })) return false;
    m.childAnchorId = createAnchor(child, { lx, ly }).id;
    m.free = true;
    delete m.pivotOnParent;
  },
  connectFree(s, { parentId, childId, parentPoint, childPoint, movable }) {
    if (childId === s.rootId || !canMount(s, parentId, childId)) return false;
    const parent = s.entities.find(e => e.id === parentId);
    const child = s.entities.find(e => e.id === childId);
    const existing = (part, point) => part.anchors.find(a => a.id === point?.anchorId);
    const pa = existing(parent, parentPoint), ca = existing(child, childPoint);
    if ((!pa && !validPoint(parentPoint)) || (!ca && !validPoint(childPoint))) return false;
    const pointOf = ({ lx, ly }) => ({ lx, ly });
    const link = { parentId, childId, free: true,
      parentAnchorId: (pa ?? createAnchor(parent, pointOf(parentPoint))).id,
      childAnchorId: (ca ?? createAnchor(child, pointOf(childPoint))).id };
    s.mounts = s.mounts.filter(m => m.childId !== childId);
    s.mounts.push(link);
    if (!movable) reducers.deleteJoint(s, { childId });
    s.selectedId = childId;
    s.connectionTool = null;
  },
  // —— #22 关节限位：挂接件可标单向/幅度上限（度，相对静置位）；空值=回默认 ±60 ——
  setLimit(s, { childId, lo, hi }) {
    const m = s.mounts.find(x => x.childId === childId && !x.rigid);
    if (!m) return;
    if (Number.isFinite(lo)) m.lo = lo; else delete m.lo;
    if (Number.isFinite(hi)) m.hi = hi; else delete m.hi;
  },
  // —— 角色身份：不认部位名，只认「哪块是主体」+「三根杆各钉在哪个零件的哪个本地坐标」 ——
  setCharacterName(s, { name }) {
    s.characterName = String(name || '').trim();
    if (!s.characterId && s.characterName) s.characterId = `ch-live-${Date.now().toString(36)}`;
  },
  setRootPart(s, { partId }) {
    if (!partId || partId === s.rootId || !s.entities.some(e => e.id === partId) || !reverseRootPath(s, partId)) return false;
    const previousMain = s.rods.main;
    const formerRoot = s.rootId;
    s.rootId = partId;
    s.selectedId = partId;
    s.connectionTool = null;
    s.rodSlot = 'main';
    bindMainAtCenter(s, partId, previousMain?.length);
    const spare = s.mounts.some(m => m.childId === formerRoot && !m.rigid)
      && !['subA', 'subB'].some(key => s.rods[key]?.partId === formerRoot);
    for (const key of ['subA', 'subB']) {
      if (s.rods[key]?.partId !== partId) continue;
      const length = s.rods[key].length;
      s.rods[key] = null;
      if (spare && !['subA', 'subB'].some(slot => s.rods[slot]?.partId === formerRoot)) {
        const old = previousMain?.partId === formerRoot ? previousMain : null;
        const point = old?.controlId ? { controlId: old.controlId } : { lx: old?.local.lx ?? 0, ly: old?.local.ly ?? 0 };
        bindRodOf(s, key, { partId: formerRoot, ...point, length });
      }
    }
  },
  bindRod(s, { key, partId, controlId, lx, ly, length, anchorId }) {
    if (key === 'main' && s.rootId && partId && partId !== s.rootId) return;   // 主杆只钉主体件：闸口放在这里，谁也绕不过
    const dup = ROD_KEYS.find(k => k !== key && sameControl(s.rods[k], { partId, controlId, lx, ly }));
    if (dup) return;                                                          // 一个点同时挂两根杆＝看着像两根、动着一根
    // PART 02 §2：一件只挂一根杆。同一件上钉两个操纵点，两根杆转的还是同一个关节角——
    // 「两个操纵对象始终同步」就是这条，落在界面上比落在物理里好解释，所以闸口同样放在这里。
    const samePart = partId && ROD_KEYS.find(k => k !== key && s.rods[k] && s.rods[k].partId === partId);
    if (samePart) return;
    bindRodOf(s, key, { key, partId, controlId, lx, ly, length, anchorId });
  },
  unbindRod(s, { key }) {
    unbindRodOf(s, key);
  },
  // 关节＝固定连接（零件仍连着），开节＝恢复可动。两条公式与 deleteJoint/restoreJoint 同源，
  // 合成一个 action 是为了「一次开关」在撤销栈里也只是一步。
  setJointMotion(s, { childId, movable }) {
    reducers[movable ? 'restoreJoint' : 'deleteJoint'](s, { childId });
  },
  // —— 造影台编辑态：切页不进撤销栈（撤销管的是手活，不该把人和「设置关节」这一页一起撤掉）——
  setEditMode(s, { editMode }) {
    if (s.editMode !== editMode) s.connectionTool = null;
    s.editMode = EDIT_MODES[editMode] ? editMode : 'parts';
    if (s.editMode !== 'rods') s.addControlOn = false;
  },
  setRodSlot(s, { key }) {
    if (key && ROD_KEYS.includes(key)) s.rodSlot = key;
  },
  setAddControlMode(s, { on }) {
    s.addControlOn = !!on && s.editMode === 'rods';
  },
  // 自定义操纵点：只往 controls 里加，绝不伪装成铆钉——铆钉是「能焊」的东西，操纵点是「手按哪儿」的东西。
  addControl(s, { partId, lx, ly, label }) {
    const c = addControlOf(s, partId, lx, ly, label);
    return c;
  },
  removeControl(s, { controlId }) {
    const had = removeControlOf(s, controlId);
    pruneRods(s);
    return had;
  },
  // 换转轴：把选中的那颗铆钉焊到父件当前铆钉位上（与 restoreJoint 同一条公式），
  // 于是关节标记原地不动、皮子跟着换一根轴转。owner='parent' 则是把整副焊接点挪到父件另一颗钉上。
  moveJoint(s, { childId, anchorId, owner = 'child' }) {
    const m = s.mounts.find(x => x.childId === childId);
    const c = s.entities.find(e => e.id === childId);
    const p = s.entities.find(e => e.id === m?.parentId);
    if (!m || !c || !p) return;
    const pool = owner === 'parent' ? p.anchors : c.anchors;
    if (!pool?.some(a => a.id === anchorId)) return;
    if (owner === 'parent') m.parentAnchorId = anchorId;
    else {
      m.childAnchorId = anchorId;
      delete m.pivotOnParent;
    }
    const pa = p.anchors.find(a => a.id === m.parentAnchorId);
    const ca = c.anchors.find(a => a.id === m.childAnchorId);
    if (!pa || !ca || m.free) return;
    const pw = anchorWorld(p, pa);
    const [dx, dy] = rotatePoint(ca.lx, ca.ly, num(c.rot));
    c.x = pw.x - dx; c.y = pw.y - dy;
    if (m.rigid) {                                      // 固定件的位姿由 rel 定义，焊接点挪了要重写
      const [lx, ly] = rotatePoint(c.x - p.x, c.y - p.y, -num(p.rot));
      m.rel = { lx, ly, lrot: num(c.rot) - num(p.rot) };
    }
  },
  // 三根杆一次落位（推荐杆位/一键沿用）：三条 bindRod 会拆成三步撤销，这里合成一步，Ctrl+Z 一次回干净。
  applyRodPlan(s, { rods }) {
    for (const key of ROD_KEYS) {
      const spec = rods?.[key];
      if (!spec) { unbindRodOf(s, key); continue; }
      // 走 bindRod 那条闸（主杆只认主体件、同点不挂两根杆），推荐杆位也不给绕过去的口子；
      // 被挡下就保留原绑定，不清空——一键采用不该把人手动钉好的那根顺手抹掉。
      reducers.bindRod(s, {
        key, partId: spec.partId, controlId: spec.controlId, anchorId: spec.anchorId,
        lx: spec.local?.lx ?? spec.lx, ly: spec.local?.ly ?? spec.ly, length: spec.length,
      });
    }
  },
  // —— PART K §2/§5/§6：布景道具。每一条都只碰 state.scene，绝不写 entities/mounts ——
  // 不进撤销栈：历史快照里只有组装体，把布景混进去，一次 Ctrl+Z 会撤出「半截布景」。
  sceneAdd(s, { item }) {
    if (!item || !item.def || !Number.isFinite(item.x) || !Number.isFinite(item.y)) return false;
    const id = `sc-${Date.now().toString(36)}-${(s.scene.items.length + 1).toString(36)}`;
    s.scene.items.push({ ...structuredClone(item), id });
    s.scene.sel = id;
  },
  sceneSet(s, { id, patch }) {
    const it = s.scene.items.find(x => x.id === id);
    if (!it) return false;
    for (const k of ['x', 'y', 's', 'rot']) if (patch[k] !== undefined && !Number.isFinite(patch[k])) return false;
    Object.assign(it, patch);
  },
  sceneRemove(s, { id }) {
    const at = s.scene.items.findIndex(x => x.id === id);
    if (at < 0) return false;
    s.scene.items.splice(at, 1);
    if (s.scene.sel === id) s.scene.sel = s.scene.items[at]?.id ?? s.scene.items[at - 1]?.id ?? null;
  },
  sceneDuplicate(s, { id }) {
    const src = s.scene.items.find(x => x.id === id);
    if (!src) return false;
    return reducers.sceneAdd(s, { item: { ...src, x: src.x + 60, y: src.y + 24 } });
  },
  // 换前/后景＝在 items 里改 layer 并挪到那一层的最前面：items 的数组序就是同层叠放序
  sceneLayer(s, { id, layer }) {
    const at = s.scene.items.findIndex(x => x.id === id);
    if (at < 0 || !SCENE_LAYERS.some(l => l.id === layer)) return false;
    const [it] = s.scene.items.splice(at, 1);
    it.layer = layer;
    const last = s.scene.items.map(x => x.layer).lastIndexOf(layer);
    s.scene.items.splice(last + 1, 0, it);
  },
  // 同层前后：和同一层的邻位互换（跨过别的层没有意义，画出来谁也不遮谁）
  sceneOrder(s, { id, step }) {
    const at = s.scene.items.findIndex(x => x.id === id);
    if (at < 0) return false;
    const dir = Math.sign(step) || 1;
    let to = at + dir;
    while (to >= 0 && to < s.scene.items.length && s.scene.items[to].layer !== s.scene.items[at].layer) to += dir;
    if (to < 0 || to >= s.scene.items.length) return false;
    [s.scene.items[at], s.scene.items[to]] = [s.scene.items[to], s.scene.items[at]];
  },
  sceneBackdrop(s, { id }) {
    s.scene.backdrop = String(id || 'plain');
  },
  sceneSelect(s, { id }) {
    if (id && !s.scene.items.some(x => x.id === id)) return false;
    s.scene.sel = id || null;
  },
  sceneEdit(s, { on }) {
    s.scene.editing = !!on;
    if (!s.scene.editing) s.scene.sel = null;
  },
  // 演出版布景随档回来：旧档没有 scene 这一格＝一个都不摆，绝不拿现在的台面冒充那一场
  sceneLoad(s, { scene }) {
    if (!scene || typeof scene !== 'object') return false;
    const items = (Array.isArray(scene.items) ? scene.items : []).filter(it =>
      it && it.def && SCENE_LAYERS.some(l => l.id === it.layer) && [it.x, it.y, it.s, it.rot].every(Number.isFinite));
    s.scene.items = items.map((it, i) => ({ ...structuredClone(it), id: it.id || `sc-load-${i + 1}` }));
    s.scene.backdrop = String(scene.backdrop || 'plain');
    s.scene.sel = null;
  },
  // 载入一份角色实例：整副换掉，历史栈按一步算（撤销该回到上一副，而不是半副）
  loadCharacter(s, { character, name }) {
    const a = assemblyFromCharacter(character);
    s.entities = a.entities;
    s.mounts = a.mounts;
    s.characterId = character.id ?? null;
    s.characterName = name ?? character.name ?? '';
    s.rootId = character.rootId ?? (a.entities[0]?.id ?? null);
    s.rods = structuredClone({ ...freshRods(), ...(character.rods || {}) });
    s.controls = a.controls;
    s.selectedId = s.rootId ?? a.entities[0]?.id ?? null;
    s.connectionTool = null;
    s.inspectBeforeStage = false;
  },
};

const listeners = [];

export function subscribe(fn) {
  listeners.push(fn);
}

// 撤销/重做：只对 entities/mounts 做整快照；setPose/mount/unmount 提交时入栈，
// 拖动过程中的 live DOM 不经过 dispatch，天然不入栈。
const HISTORY_LIMIT = 200;
const HISTORY_ACTIONS = new Set(['setPose', 'mount', 'unmount', 'removeEntity', 'deleteJoint', 'restoreJoint', 'addAnchor', 'setLimit', 'swapHead', 'propMount',
  'bindRod', 'unbindRod', 'applyRodPlan', 'setJointMotion', 'moveJoint', 'addControl', 'removeControl', 'setRootPart', 'setCharacterName', 'loadCharacter',
  'startBlank', 'addEntity', 'duplicatePart', 'mirrorPart', 'setPartStyle', 'orderPart', 'transformParts', 'connectFree', 'moveAnchor', 'removeAnchor', 'placeJointPivot']);
const past = [];
const future = [];

const snapshot = () => structuredClone({
  entities: state.entities, mounts: state.mounts, selectedId: state.selectedId,
  characterId: state.characterId, characterName: state.characterName, rootId: state.rootId, rods: state.rods, controls: state.controls,
});

// 登台模式下锁编辑：吸附/解挂/库拖入/旋转编辑/删除一律走 dispatch，这一道闸就是「stage 不可改组装体」。
// 三杆绑定与关节可动性同属创作数据，同样锁：台上改绑定会让物理结构和键帧对不上号。
const STAGE_LOCKED = new Set(['setPose', 'mount', 'unmount', 'addEntity', 'removeEntity', 'deleteJoint', 'restoreJoint', 'addAnchor', 'setLimit', 'swapHead', 'propMount',
  'bindRod', 'unbindRod', 'applyRodPlan', 'setJointMotion', 'moveJoint', 'addControl', 'removeControl', 'setRootPart', 'setCharacterName',
  'startBlank', 'duplicatePart', 'mirrorPart', 'setPartStyle', 'orderPart', 'transformParts', 'connectFree', 'moveAnchor', 'removeAnchor', 'placeJointPivot', 'loadCharacter']);

export function dispatch(action) {
  const reducer = reducers[action.type];
  if (!reducer) throw new Error(`未知 action: ${action.type}`);
  if (state.mode === 'stage' && STAGE_LOCKED.has(action.type)) return;
  const before = HISTORY_ACTIONS.has(action.type) ? snapshot() : null;
  if (reducer(state, action) === false) return false;
  if (before) {
    past.push(before);
    if (past.length > HISTORY_LIMIT) past.shift();
    future.length = 0;
  }
  poolVersion += 1;
  for (const fn of listeners) fn(state, action);
  return true;
}

function restore(snap, action) {
  state.entities = snap.entities;
  state.mounts = snap.mounts;
  state.selectedId = snap.selectedId;
  state.connectionTool = null;
  state.characterId = snap.characterId;
  state.characterName = snap.characterName;
  state.rootId = snap.rootId;
  state.rods = snap.rods;
  state.controls = snap.controls;
  poolVersion += 1;
  for (const fn of listeners) fn(state, { type: action });
}

// 撤销/重做只在组装台生效：登台期间画面由物理层驱动，历史栈一动就会和物理态串味
export function undo() {
  if (state.mode === 'stage' || !past.length) return false;
  future.push(snapshot());
  restore(past.pop(), 'undo');
  return true;
}

export function redo() {
  if (state.mode === 'stage' || !future.length) return false;
  past.push(snapshot());
  restore(future.pop(), 'redo');
  return true;
}

export function historySize() {
  return { past: past.length, future: future.length };
}

// —— 模式切换：进登台先冻一份组装体，回组装原样交还（A5）——
let stageSnapshot = null;

const notify = action => { for (const fn of listeners) fn(state, action); };

export function enterStageMode() {
  if (state.mode === 'stage') return false;
  stageSnapshot = snapshot();
  state.connectionTool = null;
  state.inspectBeforeStage = false;
  state.mode = 'stage';
  notify({ type: 'setMode', mode: 'stage' });
  return true;
}

export function exitStageMode() {
  if (state.mode !== 'stage') return false;
  if (stageSnapshot) {
    state.entities = stageSnapshot.entities;
    state.mounts = stageSnapshot.mounts;
    state.controls = stageSnapshot.controls;
    state.selectedId = stageSnapshot.selectedId;
    poolVersion += 1;
  }
  stageSnapshot = null;
  state.mode = 'assemble';
  notify({ type: 'setMode', mode: 'assemble' });
  return true;
}

export function getEntity(id) {
  return state.entities.find(e => e.id === id) || null;
}

// —— 编辑器读口：把「此刻画布上有什么」摊平成三个编辑态要用的视图 ——
// 零件的全部操纵点（件心 + 铆钉 + 自定义点）：画布画点、命中判定、面板下拉都从这里取。
// 每次 dispatch 让版本号 +1，缓存随之作废：mergeControls 要现算铆钉，指针移动里反复全量重建不值。
let poolVersion = 0;
let poolCache = null;
export function controlPool() {
  if (!poolCache || poolCache.v !== poolVersion) {
    poolCache = { v: poolVersion, list: mergeControls(state.entities, state.controls) };
  }
  return poolCache.list;
}

export function controlsOfEntity(id) {
  return controlPool().filter(c => c.partId === id);
}

// —— PART J §2：上屏的位置名只说人话 ——
// 铆钉的内部编号（rivet-7、grip）对用户没有任何意义，按它在件面上的方位起中文名；
// 用户自己命名的操纵点（「尾梢」「翼梢」）就用他自己的名字。内部 id 仍然留在 data-* 与「高级」里，一样不丢。
const HAS_CJK = /[　-〿㐀-鿿豈-﫿＀-￯]/;
const cjk = v => (HAS_CJK.test(String(v || '')) ? String(v) : null);

export function anchorName(part, anchor) {
  if (!anchor) return '连接点';
  const named = cjk(anchor.label);
  if (named) return named;
  const w = Math.abs(part?.w) || 1, h = Math.abs(part?.h) || 1;
  const vert = anchor.ly < -h * .18 ? '上' : anchor.ly > h * .18 ? '下' : '';
  const horz = anchor.lx < -w * .18 ? '左' : anchor.lx > w * .18 ? '右' : '';
  const face = `${horz}${vert}`;
  return face ? `${face}连接点` : '中部连接点';
}

export function anchorFaceName(partId, anchorId) {
  const part = getEntity(partId);
  return anchorName(part, part?.anchors?.find(a => a.id === anchorId));
}

export function controlLabel(partId, controlId) {
  const part = getEntity(partId) || state.entities.find(e => e.id === partId);
  if (!controlId) return '件心';
  const c = controlPool().find(x => x.id === controlId);
  if (c?.from === 'center') return '件心';
  if (c?.from === 'custom') return cjk(c.label) || '自定义点';
  return cjk(String(controlId).split('@').at(-1))
    || anchorName(part, part?.anchors?.find(a => controlId === `${part?.id}@${a.id}`));
}

// 关节视图：一条挂载=一个关节位；movable 由 rigid 取反，pivot 取子铆钉此刻的世界位
export function jointsView() {
  const out = [];
  for (const m of state.mounts) {
    const c = state.entities.find(e => e.id === m.childId);
    const p = state.entities.find(e => e.id === m.parentId);
    if (!c || !p) continue;
    const ca = c.anchors.find(a => a.id === m.childAnchorId);
    const pa = p.anchors.find(a => a.id === m.parentAnchorId);
    const cw = ca ? anchorWorld(c, ca) : { x: c.x, y: c.y };
    const pw = pa ? anchorWorld(p, pa) : { x: p.x, y: p.y };
    const w = m.pivotOnParent ? pw : cw;
    out.push({
      childId: c.id, parentId: p.id, mount: m, movable: !m.rigid,
      childAnchorId: m.childAnchorId ?? null, parentAnchorId: m.parentAnchorId ?? null,
      x: w.x, y: w.y,
      pw, cw,
      lo: Number.isFinite(m.lo) ? m.lo : null,
      hi: Number.isFinite(m.hi) ? m.hi : null,
    });
  }
  return out;
}

// 落一个自定义操纵点并回吐那条记录（dispatch 不返回东西，面板要拿 id 才知道选中了哪个）
export function addControlAt(partId, lx, ly, label) {
  const before = state.controls.length;
  dispatch({ type: 'addControl', partId, lx, ly, label });
  return state.controls[before]
    || state.controls.find(c => c.partId === partId && Math.hypot(c.lx - lx, c.ly - ly) < 2)
    || null;
}

// 绑杆的唯一入口：主杆只认主体件、同一个点不许被两根杆占——先拦再走 dispatch，
// 拦下时撤销栈一步都不出，界面还能拿到一句人话说明为什么没绑上。
export function bindRodTo(key, spec = {}) {
  const slot = ROD_SLOTS[key];
  if (!slot) return { ok: false, error: `未知杆位：${key}` };
  if (key === 'main' && state.rootId && spec.partId && spec.partId !== state.rootId) {
    return { ok: false, error: `主杆只钉在主体件上：这一件请挂到 ${ROD_SLOTS.subA.label} / ${ROD_SLOTS.subB.label}` };
  }
  const dup = ROD_KEYS.find(k => k !== key && sameControl(state.rods[k], spec));
  if (dup) return { ok: false, error: `${ROD_SLOTS[dup].label} 已经钉在这个点上：先解开那一根` };
  // PART 02 §2：一根零件只挂一根杆。同件换点重钉＝两根杆转同一个关节角，界面上是两根、演起来只有一根动。
  const samePart = spec.partId && ROD_KEYS.find(k => k !== key && state.rods[k]?.partId === spec.partId);
  if (samePart) return { ok: false, error: `${ROD_SLOTS[samePart].label}已经钉在这件零件上：一根零件只挂一根杆，请给这一根换个零件` };
  if (!state.entities.some(e => e.id === spec.partId)) {
    return { ok: false, error: '这一件不在当前角色里：先在「拼装零件」里把它挂上或换一件' };
  }
  if (spec.controlId && !controlPool().some(c => c.id === spec.controlId && c.partId === spec.partId)) {
    return { ok: false, error: '这个操纵点已经不在了（件或点被删过）：换一个点再钉' };
  }
  dispatch({ type: 'bindRod', key, ...spec });
  const b = state.rods[key];
  return b ? { ok: true, binding: b } : { ok: false, error: '绑定未生效：零件或操纵点不在这一副里' };
}

const sameControl = (b, spec) => !!b && b.partId === spec.partId && (
  (b.controlId && spec.controlId && b.controlId === spec.controlId)
  || (!spec.controlId && b.local && Number.isFinite(spec.lx) && Math.hypot(b.local.lx - spec.lx, b.local.ly - spec.ly) < 2));

// 把此刻的活动缓冲收成一份角色实例（创作数据的完整快照，含自定义操纵点与三杆绑定）
export function currentCharacter(name) {
  return characterFromAssembly(name || state.characterName, state.entities, state.mounts, {
    id: state.characterId, rootId: state.rootId, rods: state.rods, controls: state.controls,
  });
}

// 登台用：只有真绑过杆才返回对象，否则 null＝让物理层走原来的几何启发式，旧作品行为逐字不变
export function activeRodBindings() {
  return state.rods && Object.values(state.rods).some(Boolean) ? structuredClone(state.rods) : null;
}

// —— PART K §5：布景的读取口。渲染层只认这两个，别处不直接摸 state.scene ——
export const sceneItemsOf = layer => state.scene.items.filter(it => it.layer === layer);
export const sceneSnapshot = () => ({ backdrop: state.scene.backdrop, items: structuredClone(state.scene.items) });
