// 通用角色数据结构：把「一副皮影」从人形骨架假设里解耦出来。
// 三层定义各自独立——
//   link    连接节点：谁挂在谁身上、用哪对铆钉。
//   joint   可动关节：这条连接能不能相对转、转心在哪、上下限多少。
//   control 操纵点：杆子作用于哪个零件的哪个本地坐标（可以是翼尖、尾梢、蹄甲，不必是关节中心）。
// 关掉可动只改 joint.movable，link 原样留着——「不转了」等于固定连接，绝不等于脱开。
// 本模块只碰数据：零 DOM、零 store 依赖（store 反过来引它）。
import { rotatePoint, anchorWorld } from './math-utils.js';

export const CHARACTER_V = 2;
export const JOINT_LIMIT_DEFAULT = 60;          // 与 physics PIECE_LIMIT_DEG 同口径
export const CENTER_CONTROL = 'center';

export const ROD_SLOTS = {
  main: { key: 'main', label: '主杆', glove: '拇指', finger: 'thumb', side: 'main', color: '#e2513b' },
  subA: { key: 'subA', label: '副杆 A', glove: '食指', finger: 'index', side: 'left', color: '#259c8a' },
  subB: { key: 'subB', label: '副杆 B', glove: '中指', finger: 'middle', side: 'right', color: '#f4c456' },
};
export const ROD_KEYS = ['main', 'subA', 'subB'];
export const emptyRods = () => ({ main: null, subA: null, subB: null });

// 物理/手势层现认 main/left/right 三个槽名；等第二阶段统一改口 rodKey 时只动这两行
export const sideOfRod = key => ROD_SLOTS[key]?.side ?? null;
export const rodKeyOfSide = side => ROD_KEYS.find(k => ROD_SLOTS[k].side === side) ?? null;

// 灵兽可用的中性零件种类：不预设头/双手/双腿，数量与形态都由拼装结果决定
export const PART_KINDS = [
  { id: 'trunk', name: '躯干' }, { id: 'head', name: '头部' }, { id: 'forelimb', name: '前肢' },
  { id: 'hindlimb', name: '后肢' }, { id: 'wing', name: '翅膀' }, { id: 'fin', name: '鳍部' }, { id: 'tail', name: '尾部' },
  { id: 'decor', name: '装饰' }, { id: 'prop', name: '道具' }, { id: 'custom', name: '自定义' },
];
const KIND_IDS = new Set(PART_KINDS.map(k => k.id));
// role 是旧作品里的人形标注，只向上兼容地读一次；认不出的一律 custom，绝不反向改写旧数据
const KIND_OF_ROLE = { 躯干: 'trunk', 头: 'head', 首: 'head', 大臂: 'forelimb', 小臂: 'forelimb', 手: 'forelimb', 腿: 'hindlimb', 足: 'hindlimb' };
const KIND_OF_CATEGORY = { body: 'trunk', head: 'head', limb: 'forelimb', decor: 'decor', prop: 'prop' };

export const kindOfPart = p => (KIND_IDS.has(p?.kind) ? p.kind
  : KIND_OF_ROLE[String(p?.role || '').trim()] || KIND_OF_CATEGORY[p?.category]
    || (KIND_IDS.has(p?.category) ? p.category : null));

export const controlIdOf = (partId, anchorId) => `${partId}@${anchorId}`;

// 同一个函数既能吃角色实例（parts）也能吃组装台的活动缓冲（entities）：
// 编辑器和存档走两条路，但校验规则必须只有一份，否则「编辑器里能绑、存出去再读就绑不上」。
const partsOf = char => (char && (char.parts || char.entities)) || [];
// 只有真角色实例带 updatedAt；store 的活动缓冲没这个字段，不该被顺手添一个
const touch = obj => { if (obj && obj.updatedAt != null) obj.updatedAt = Date.now(); };

// 件心 / 铆钉 / 自定义 三类操纵点分开看：只有自定义点是需要随档存取的创作数据，
// 前两类由零件自己的 anchors 现算，改一颗铆钉不该在 controls 里留下一条对不上的旧记录。
export const isCustomControl = c => c?.from === 'custom';
export const customControlsOf = char => (char?.controls || []).filter(isCustomControl);

// 每个零件天然带两类操纵点：件心 + 它自己的每一颗铆钉。自定义点走 addControl。
export function controlsOfPart(part) {
  const out = [{ id: controlIdOf(part.id, CENTER_CONTROL), partId: part.id, lx: 0, ly: 0, label: '件心', from: 'center' }];
  for (const a of part.anchors || []) {
    if (a.custom) continue;
    out.push({ id: controlIdOf(part.id, a.id), partId: part.id, lx: a.lx, ly: a.ly, label: a.id, from: 'anchor' });
  }
  return out;
}

let uid = 0;
export function newCharacterId() {
  uid += 1;
  return `ch-${Date.now().toString(36)}-${uid.toString(36)}`;
}

const num = v => (Number.isFinite(v) ? v : 0);

function normalizeBinding(raw, parts) {
  if (!raw || typeof raw !== 'object') return null;
  const slot = ROD_SLOTS[raw.key];
  const part = parts.find(p => p.id === raw.partId);
  const lx = Number(raw.local?.lx), ly = Number(raw.local?.ly);
  if (!slot || !part || !Number.isFinite(lx) || !Number.isFinite(ly)) return null;
  return {
    key: slot.key, side: slot.side, glove: slot.glove, finger: slot.finger, label: slot.label,
    color: typeof raw.color === 'string' ? raw.color : slot.color,
    partId: part.id, controlId: typeof raw.controlId === 'string' ? raw.controlId : null,
    local: { lx, ly },
    length: Number.isFinite(Number(raw.length)) && Number(raw.length) > 0 ? Number(raw.length) : null,
    boundAt: Number.isFinite(raw.boundAt) ? raw.boundAt : 0,
  };
}

export function normalizeRods(rods, parts = []) {
  const out = emptyRods();
  for (const k of ROD_KEYS) out[k] = normalizeBinding(rods?.[k], parts);
  return out;
}

function rootOf(parts, links) {
  const mounted = new Set(links.map(l => l.childId));
  const roots = parts.filter(p => !mounted.has(p.id));
  const byKind = kind => roots.find(p => kindOfPart(p) === kind) || parts.find(p => kindOfPart(p) === kind);
  return (byKind('trunk') || roots[0] || parts[0])?.id ?? null;
}

export const linkIdOf = childId => `lk-${childId}`;

// 自动点（件心+铆钉）打底，自定义点按 id 去重后盖上去；认不到所属零件的自定义点直接丢，
// 免得删了件再建角色时留下一个谁也引不到的操纵点。
export function mergeControls(parts, extras) {
  const byId = new Map(parts.map(p => [p.id, p]));
  const out = parts.flatMap(controlsOfPart);
  const seen = new Set(out.map(c => c.id));
  for (const c of extras || []) {
    if (!isCustomControl(c) || seen.has(c.id) || !byId.has(c.partId)) continue;
    if (!Number.isFinite(c.lx) || !Number.isFinite(c.ly)) continue;
    out.push({ id: c.id, partId: c.partId, lx: c.lx, ly: c.ly, label: c.label || '操纵点', from: 'custom' });
    seen.add(c.id);
  }
  return out;
}

// 从「组装台此刻的零件 + 挂法」建出一份角色实例（创作数据，不含任何运行态）
export function characterFromAssembly(name, entities, mounts, opts = {}) {
  const parts = (entities || []).map(e => ({ ...structuredClone(e), kind: opts.kind?.[e.id] ?? kindOfPart(e) ?? 'custom' }));
  const byId = new Map(parts.map(p => [p.id, p]));
  const links = [];
  const joints = [];
  for (const m of mounts || []) {
    const child = byId.get(m.childId);
    if (!child || !byId.has(m.parentId)) continue;
    const link = {
      id: linkIdOf(m.childId), parentId: m.parentId, childId: m.childId,
      parentAnchorId: m.parentAnchorId ?? null, childAnchorId: m.childAnchorId ?? null,
      ...(m.free ? { free: true } : {}),
      ...(m.pivotOnParent ? { pivotOnParent: true } : {}),
    };
    const ca = child.anchors?.find(a => a.id === link.childAnchorId);
    let pivot = { lx: ca?.lx ?? 0, ly: ca?.ly ?? 0 };
    if (m.pivotOnParent) {
      const parent = byId.get(m.parentId);
      const pa = parent.anchors?.find(a => a.id === link.parentAnchorId) ?? { lx: 0, ly: 0 };
      const world = anchorWorld(parent, pa);
      const [lx, ly] = rotatePoint(world.x - child.x, world.y - child.y, -child.rot);
      pivot = { lx, ly };
    }
    links.push(link);
    joints.push({
      id: `jt-${m.childId}`, linkId: link.id, childId: m.childId,
      movable: !m.rigid,
      pivot,
      lo: Number.isFinite(m.lo) ? m.lo : null,
      hi: Number.isFinite(m.hi) ? m.hi : null,
      rest: m.rigid && m.rel ? structuredClone(m.rel) : null,
    });
  }
  return {
    v: CHARACTER_V,
    id: opts.id || newCharacterId(),
    name: String(name || '').trim() || '未命名角色',
    rootId: opts.rootId || rootOf(parts, links),
    createdAt: opts.createdAt || Date.now(),
    updatedAt: Date.now(),
    parts, links, joints,
    controls: mergeControls(parts, opts.controls),
    rods: normalizeRods(opts.rods, parts),
  };
}

const PART_OWN_KEYS = new Set(['kind']);

export function entityOfPart(part) {
  const e = structuredClone(part);
  for (const k of PART_OWN_KEYS) delete e[k];
  return e;
}

export function mountOfLink(link, joint) {
  const m = { parentId: link.parentId, childId: link.childId };
  if (link.free) m.free = true;
  if (link.pivotOnParent) m.pivotOnParent = true;
  if (link.parentAnchorId != null) m.parentAnchorId = link.parentAnchorId;
  if (link.childAnchorId != null) m.childAnchorId = link.childAnchorId;
  if (joint && !joint.movable) {
    m.rigid = true;
    if (joint.rest) m.rel = structuredClone(joint.rest);
  }
  if (joint && Number.isFinite(joint.lo)) m.lo = joint.lo;
  if (joint && Number.isFinite(joint.hi)) m.hi = joint.hi;
  return m;
}

// 交还给现有渲染/物理：它们照旧只认 entities + mounts，本阶段不重写任何一条运行路径。
// controls 只回吐自定义点——件心与铆钉由零件自己的 anchors 现算，不进这条缓冲。
export function assemblyFromCharacter(char) {
  const jointsByLink = new Map((char.joints || []).map(j => [j.linkId, j]));
  return {
    entities: (char.parts || []).map(entityOfPart),
    mounts: (char.links || []).map(l => mountOfLink(l, jointsByLink.get(l.id))),
    controls: customControlsOf(char).map(c => ({ ...c })),
  };
}

export function partOf(char, partId) {
  return partsOf(char).find(p => p.id === partId) || null;
}

export function jointOfPart(char, partId) {
  return (char.joints || []).find(j => j.childId === partId) || null;
}

// 落一个自定义操纵点：同一件上离已有点太近（<2px）视作重复，直接回那一个，
// 免得连点两下就多出两根重合的杆位、面板里分不清选的是哪个。
export function addControl(char, partId, lx, ly, label) {
  const part = partOf(char, partId);
  if (!part || !Number.isFinite(lx) || !Number.isFinite(ly)) return null;
  const parts = partsOf(char);
  char.controls = char.controls || parts.flatMap(controlsOfPart);
  const near = mergeControls(parts, char.controls).find(c => c.partId === partId && Math.hypot(c.lx - lx, c.ly - ly) < 2);
  if (near) return near;
  const n = customControlsOf(char).filter(c => c.partId === partId).length + 1;
  const id = controlIdOf(partId, `cp${n}-${Date.now().toString(36)}`);
  const c = { id, partId, lx, ly, label: label || `操纵点 ${n}`, from: 'custom' };
  char.controls.push(c);
  touch(char);
  return c;
}

export function removeControl(char, controlId) {
  const list = char.controls || [];
  const i = list.findIndex(c => c.id === controlId && isCustomControl(c));
  if (i < 0) return false;
  list.splice(i, 1);
  for (const key of ROD_KEYS) {
    if (char.rods?.[key]?.controlId === controlId) char.rods[key] = null;   // 删点先卸杆：不许留悬空引用
  }
  touch(char);
  return true;
}

// 关节日光口径与 store.setLimit 一致：写数字=设限，写非数字=清限（回默认 ±60）
export function setJointLimit(char, childId, lo, hi) {
  const j = jointOfPart(char, childId);
  if (!j) return false;
  if (Number.isFinite(lo)) j.lo = lo; else j.lo = null;
  if (Number.isFinite(hi)) j.hi = hi; else j.hi = null;
  char.updatedAt = Date.now();
  return true;
}

// 可动 ⇄ 固定：两条分支的位姿公式与 store.deleteJoint / restoreJoint 逐字同式，
// 因为同一份数据既要从这里过，也要从编辑器里过，两套算法一旦分叉就会出现「存进去再读出来跳一位」。
export function setJointMotion(char, childId, movable) {
  const joint = jointOfPart(char, childId);
  if (!joint || !!movable === joint.movable) return false;
  const link = (char.links || []).find(l => l.id === joint.linkId);
  const parent = partOf(char, link?.parentId);
  const child = partOf(char, childId);
  if (!link || !parent || !child) return false;
  if (movable) {
    if (joint.rest) {
      const [ox, oy] = rotatePoint(joint.rest.lx, joint.rest.ly, num(parent.rot));
      child.x = parent.x + ox; child.y = parent.y + oy; child.rot = num(parent.rot) + joint.rest.lrot;
      joint.rest = null;
    }
    const pa = parent.anchors?.find(a => a.id === link.parentAnchorId);
    const ca = child.anchors?.find(a => a.id === link.childAnchorId);
    if (pa && ca && !link.free) {
      const pw = anchorWorld(parent, pa);
      const [dx, dy] = rotatePoint(ca.lx, ca.ly, num(child.rot));
      child.x = pw.x - dx; child.y = pw.y - dy;
    }
    joint.movable = true;
  } else {
    const [lx, ly] = rotatePoint(child.x - parent.x, child.y - parent.y, -num(parent.rot));
    joint.rest = { lx, ly, lrot: num(child.rot) - num(parent.rot) };
    joint.movable = false;                      // link 不删：零件仍然连着，只是不再相对转
  }
  char.updatedAt = Date.now();
  return true;
}

// 绑杆：先认零件、再认操纵点（controlId 或显式 lx/ly），杆长可空＝沿用静置长度
export function bindRod(target, key, spec = {}) {
  const slot = ROD_SLOTS[key];
  if (!slot) return { ok: false, error: `未知杆位：${key}` };
  const parts = target.parts || target.entities || [];
  const part = parts.find(p => p.id === spec.partId);
  if (!part) return { ok: false, error: '绑定的零件不在这个角色里' };
  let local = null;
  let controlId = null;
  if (spec.controlId) {
    const pool = mergeControls(parts, target.controls);
    const c = pool.find(x => x.id === spec.controlId && x.partId === part.id);
    if (!c) return { ok: false, error: '操纵点不存在或不属于该零件' };
    local = { lx: c.lx, ly: c.ly };
    controlId = c.id;
  } else if (Number.isFinite(spec.lx) && Number.isFinite(spec.ly)) {
    local = { lx: spec.lx, ly: spec.ly };
    controlId = spec.anchorId ? controlIdOf(part.id, spec.anchorId) : null;
  } else {
    return { ok: false, error: '缺少操纵点：给 controlId 或 lx/ly' };
  }
  const binding = normalizeBinding({ ...spec, key, partId: part.id, controlId, local }, parts);
  if (!binding) return { ok: false, error: '绑定数据不完整' };
  binding.boundAt = Date.now();
  target.rods = target.rods || emptyRods();
  target.rods[key] = binding;
  if (target.updatedAt != null) target.updatedAt = Date.now();
  return { ok: true, binding };
}

export function unbindRod(target, key) {
  if (!ROD_SLOTS[key] || !target.rods) return false;
  const had = !!target.rods[key];
  target.rods[key] = null;
  if (had && target.updatedAt != null) target.updatedAt = Date.now();
  return had;
}

// 三杆建议位：主杆取躯干/根件，两副杆取「离主杆最远」与「离它最远」的两个可动件，
// 每根落到该件离转心最远的那颗铆钉上——翼尖、尾梢、蹄甲自己就会胜出，不需要任何部位名。
export function suggestRods(char) {
  const parts = partsOf(char);
  if (!parts.length) return emptyRods();
  const joints = char.joints || [];
  const movable = new Set(joints.filter(j => j.movable).map(j => j.childId));
  const root = partOf(char, char.rootId) || parts[0];
  const main = root;
  const far = (a, b) => Math.hypot(num(a.x) - num(b.x), num(a.y) - num(b.y));
  const connected = new Set([root.id]);
  const children = new Map();
  for (const { parentId, childId } of char.links || []) {
    const siblings = children.get(parentId) ?? [];
    siblings.push(childId);
    children.set(parentId, siblings);
  }
  for (const id of connected) for (const childId of children.get(id) ?? []) connected.add(childId);
  const pool = parts.filter(p => p.id !== main.id && connected.has(p.id) && movable.has(p.id));
  const tipControl = p => {
    const jt = jointOfPart(char, p.id);
    const px = num(jt?.pivot?.lx), py = num(jt?.pivot?.ly);
    const cs = controlsOfPart(p).filter(c => c.from === 'anchor');
    if (!cs.length) return { controlId: null, lx: 0, ly: 0 };
    const c = cs.reduce((a, b) => (Math.hypot(b.lx - px, b.ly - py) > Math.hypot(a.lx - px, a.ly - py) ? b : a));
    return { controlId: c.id, lx: c.lx, ly: c.ly };
  };
  const out = emptyRods();
  const put = (key, p) => {
    if (!p) return;
    const c = tipControl(p);
    const r = bindRod(char, key, { partId: p.id, controlId: c.controlId, lx: c.lx, ly: c.ly });
    if (r.ok) out[key] = r.binding;
  };
  if (movable.has(main.id) || main.id === root.id) put('main', main);
  const a = pool.reduce((x, y) => (far(y, main) > far(x, main) ? y : x), pool[0]);
  put('subA', a);
  const rest = pool.filter(p => p !== a && p !== main);
  put('subB', rest.reduce((x, y) => (far(y, a || main) > far(x, a || main) ? y : x), rest[0]));
  return out;
}

export function statsOf(char) {
  return {
    id: char.id, name: char.name, parts: (char.parts || []).length, links: (char.links || []).length,
    joints: (char.joints || []).length, movable: (char.joints || []).filter(j => j.movable).length,
    controls: (char.controls || []).length,
    rodsBound: ROD_KEYS.filter(k => char.rods?.[k]).length,
  };
}

// 复制出一个完全独立的实例：连号都换，两份之间没有任何共享引用。
// slot<=0 ＝「同一个角色再存一份」：零件号保持原样（存档里另立名字时用），只换角色 ID。
export function cloneCharacter(char, { name, slot = 2, shift = 0 } = {}) {
  const tag = slot > 0 ? `#${slot}` : '';
  const rid = id => (id == null || !tag ? id : `${id}${tag}`);
  const c = structuredClone(char);
  c.id = newCharacterId();
  c.name = String(name || `${char.name}·${slot}`);
  c.createdAt = Date.now();
  c.updatedAt = Date.now();
  c.parts = (c.parts || []).map(p => ({ ...p, id: rid(p.id), x: num(p.x) + shift }));
  c.links = (c.links || []).map(l => ({ ...l, id: rid(l.id), parentId: rid(l.parentId), childId: rid(l.childId) }));
  c.joints = (c.joints || []).map(j => ({ ...j, id: rid(j.id), linkId: rid(j.linkId), childId: rid(j.childId) }));
  c.controls = (c.controls || []).map(x => ({ ...x, id: `${rid(x.partId)}@${String(x.id).split('@').slice(1).join('@')}`, partId: rid(x.partId) }));
  c.rootId = c.rootId ? rid(c.rootId) : null;
  c.rods = normalizeRods(Object.fromEntries(ROD_KEYS.map(k => {
    const b = char.rods?.[k];
    if (!b) return [k, null];
    return [k, { ...b, partId: rid(b.partId), controlId: b.controlId ? rid(b.controlId) : null }];
  })), c.parts);
  return c;
}

export function serializeCharacter(char) {
  return JSON.stringify(char);
}

export function deserializeCharacter(raw) {
  let o = raw;
  if (typeof raw === 'string') {
    try { o = JSON.parse(raw); } catch { return null; }
  }
  return normalizeCharacter(o);
}

// v1 成品只有 {name, entities, mounts, savedAt}：按同一套三层定义重建，旧档不改写也能上台
export function normalizeCharacter(o) {
  if (!o || typeof o !== 'object') return null;
  if (!Array.isArray(o.parts) && Array.isArray(o.entities)) {
    return characterFromAssembly(o.name, o.entities, o.mounts, {
      id: o.id, createdAt: o.savedAt || o.createdAt, rods: o.rods,
    });
  }
  if (!Array.isArray(o.parts) || !o.parts.length) return null;
  const char = characterFromAssembly(o.name, [], [], { id: o.id, createdAt: o.createdAt });
  char.parts = structuredClone(o.parts);
  char.links = structuredClone(o.links || []);
  char.joints = structuredClone(o.joints || []);
  char.controls = Array.isArray(o.controls) && o.controls.length ? mergeControls(char.parts, o.controls) : char.parts.flatMap(controlsOfPart);
  char.rootId = typeof o.rootId === 'string' && char.parts.some(p => p.id === o.rootId) ? o.rootId : rootOf(char.parts, char.links);
  char.rods = normalizeRods(o.rods, char.parts);
  char.updatedAt = Number.isFinite(o.updatedAt) ? o.updatedAt : Date.now();
  return char;
}
