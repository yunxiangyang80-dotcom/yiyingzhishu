// 成品存档：给「登台选角 1–2」提供素材，也作为个人资源库的最小落地形态。
// 2.0 产品代码此前没有任何存档机制（1.0 的 localStorage 戏单没有移植），所以这里直接用 localStorage。
// v2 起，每条成品存的是 character.js 的通用角色实例（parts/links/joints/controls/rods），
// entities+mounts 只在读出口临时派生：存档里只有一份真相，不会改了一处漏了另一处。
// 只读 store 的画布尺寸用来安置第二副，不 dispatch、不碰渲染。

import { state } from './store.js';
import {
  CHARACTER_V, assemblyFromCharacter, characterFromAssembly, cloneCharacter,
  normalizeCharacter, ROD_KEYS,
} from './character.js';

const KEY = 'piying2.characters.v1';      // 键名不动：换名＝把用户已存的成品丢在原地读不到
const V2 = CHARACTER_V;
const MAX_STAGED = 2;                     // 交付物3：台上最多两副

function readAll() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const data = JSON.parse(raw);
    return Array.isArray(data.items) ? data.items.filter(x => x && x.name) : [];
  } catch {
    return [];                            // 读不到就当没有：存档是锦上添花，不该把台子卡死
  }
}

function writeAll(items) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ v: V2, items }));
    return { ok: true };
  } catch (e) {
    // §4：回执给人看的是「下一步做什么」，不是异常名。超额与无痕这两种在这台机器上最常见，各给一句；
    // 其余少见情况才退回原始名字，至少排查时看得见。
    const name = String((e && e.name) || e || '');
    const friendly = name === 'QuotaExceededError' || (e && e.code === 22)
      ? '这台浏览器已经存满：删掉几个不用的影人再存'
      : (name === 'SecurityError' || name === 'NS_ERROR_DOM_SECURITY_ERR')
        ? '这台浏览器不许写入存档（无痕模式或权限被拦）' : name;
    return { ok: false, error: friendly };   // 隐私模式/超额都走这里
  }
}

// v1 条目只有 {name, entities, mounts, savedAt}：就地补建成 v2 角色实例，旧档不改写也能读。
// 老档没有角色 ID，按名字给一个稳定的（同一条档每次读出来同一个号，不会一读就换人）。
function toChar(item) {
  if (item.character) return normalizeCharacter(item.character) || normalizeCharacter({ ...item, id: item.character.id });
  const legacyId = item.id || `ch-legacy-${encodeURIComponent(item.name)}`;
  const c = normalizeCharacter({ ...item, id: legacyId });
  if (c) c.updatedAt = item.savedAt || c.updatedAt;
  return c;
}

function entryOf(char) {
  return { name: char.name, savedAt: char.updatedAt || Date.now(), character: char };
}

function findChar(name) {
  const key = String(name || '').trim();
  const item = readAll().find(c => c.name === key);
  return item ? toChar(item) : null;
}

export function listCharacters() {
  return readAll().map(item => {
    const c = toChar(item);
    return {
      name: item.name,
      id: c?.id ?? null,
      pieces: c ? c.parts.length : (Array.isArray(item.entities) ? item.entities.length : 0),
      mounts: c ? c.links.length : (Array.isArray(item.mounts) ? item.mounts.length : 0),
      joints: c ? c.joints.filter(j => j.movable).length : 0,
      controls: c ? c.controls.length : 0,
      rods: c ? ROD_KEYS.filter(k => c.rods[k]).length : 0,
      savedAt: item.savedAt || c?.updatedAt || null,
    };
  });
}

// 命名保存：同名直接覆盖（成品就是「这一个角色现在长什么样」）
// 第 3/4 参兼容旧调用：opts 可给 {id, rootId, rods}，不给则从 store 的活动缓冲里取身份。
export function saveCharacter(name, entities, mounts, opts = {}) {
  const key = String(name || '').trim();
  if (!key) return { ok: false, error: '名字不能为空' };
  if (!Array.isArray(entities) || !entities.length) return { ok: false, error: '没有可保存的零件' };
  // 引用相同＝存的确实是「正在编辑这一副」，才把画布上的角色身份一起带走；
  // 外部塞进来的一批零件（借头探针、脚本导入）与活动缓冲无关，身份一律留空。
  const live = entities === state.entities;
  const old = readAll().find(c => c.name === key);
  const prev = old ? toChar(old) : null;
  const char = characterFromAssembly(key, entities, mounts, {
    id: opts.id ?? prev?.id ?? (live ? state.characterId : null),
    rootId: opts.rootId ?? (live && state.entities.some(e => e.id === state.rootId) ? state.rootId : null),
    rods: opts.rods ?? (live ? state.rods : null),
    controls: opts.controls ?? (live ? state.controls : null),
    createdAt: prev?.createdAt || old?.savedAt,
    kind: opts.kind ?? (prev ? Object.fromEntries(prev.parts.map(p => [p.id, p.kind])) : null),
  });
  const items = readAll().filter(c => c.name !== key);
  items.push(entryOf(char));
  const w = writeAll(items);
  return w.ok ? { ok: true, name: key, pieces: char.parts.length, id: char.id } : w;
}

// 直接存档一份角色实例（第二阶段编辑器改完整副交回这里）
export function saveCharacterModel(char, { rename } = {}) {
  if (!char || !Array.isArray(char.parts) || !char.parts.length) return { ok: false, error: '没有可保存的零件' };
  const key = String(rename || char.name || '').trim();
  if (!key) return { ok: false, error: '名字不能为空' };
  char.name = key;
  const model = normalizeCharacter(char);
  if (!model) return { ok: false, error: '角色数据不完整' };
  const items = readAll().filter(c => c.name !== key);
  items.push(entryOf(model));
  return writeAll(items);
}

// 读出口仍然给 entities + mounts：渲染层/事件层/登台选角都吃这两个数组，本阶段不重写任何一条运行路径
export function getCharacter(name) {
  const c = findChar(name);
  if (!c) return null;
  const a = assemblyFromCharacter(c);
  return { name: c.name, id: c.id, savedAt: c.updatedAt || null, character: c, ...a };
}

// 通用角色实例本身（带 parts/links/joints/controls/rods）
export function getCharacterModel(name) {
  return findChar(name);
}

// 模块6：创作中的草稿。只在组装台取当前活动缓冲，产出一份通用角色实例——
// 落盘交给 vault.js 的 IndexedDB（自定义上传的贴图可能是几 MB 的 data URL，绝不能进 localStorage）。
export function draftFromAssembly(name) {
  if (!state.entities.length) return null;
  return characterFromAssembly(String(name || '').trim() || '未命名影人', state.entities, state.mounts, {
    id: state.characterId,
    rootId: state.rootId,
    rods: state.rods,
    controls: state.controls,
  });
}

// 改名：只动名字这一格，角色 ID / 零件号 / 存档顺序都不变（改名不是造新角色）。
export function renameCharacter(name, newName) {
  const key = String(name || '').trim();
  const to = String(newName || '').trim();
  if (!key || !to) return { ok: false, error: '名字不能为空' };
  if (key === to) return { ok: true, name: to };
  const items = readAll();
  if (items.some(c => c.name === to)) return { ok: false, error: `已经有叫「${to}」的成品` };
  const hit = items.find(c => c.name === key);
  if (!hit) return { ok: false, error: '这个成品不存在' };
  hit.name = to;
  if (hit.character) hit.character.name = to;
  return writeAll(items).ok ? { ok: true, name: to, id: hit.character?.id ?? null } : { ok: false, error: '存档写入失败' };
}

export function deleteCharacter(name) {
  const key = String(name || '').trim();
  const items = readAll();
  const rest = items.filter(c => c.name !== key);
  if (rest.length === items.length) return false;
  writeAll(rest);
  return true;
}

// 复制成品：另起一个名字，得到一份完全独立的实例（换号 + 深度克隆），两份之间不共享任何可变引用
export function copyCharacter(name, newName) {
  const src = findChar(name);
  if (!src) return { ok: false, error: '原成品不存在' };
  const key = String(newName || '').trim() || `${src.name}·副本`;
  const dup = cloneCharacter(src, { name: key, slot: 0 });   // slot 0＝零件号不动，只换一个角色实例
  const items = readAll().filter(c => c.name !== key);
  items.push(entryOf(dup));
  const w = writeAll(items);
  return w.ok ? { ok: true, name: key, id: dup.id, pieces: dup.parts.length } : w;
}

// 第二副起整体平移：成品存的是自己那套坐标，两副原样叠上台会重合成一团，
// 把手也全落在同一处（就近认领只会给一个人）。纯平移不动挂载树里的相对关系。
function sideShift(entities) {
  const xs = entities.flatMap(e => [e.x - e.w / 2, e.x + e.w / 2]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  const margin = Math.min(40, (x1 - x0) * .05);
  const target = Math.round(state.canvas.w * .72 - (x0 + x1) / 2);      // 第二副站右半台
  return Math.max(-Math.round(x0 - margin), Math.min(target, Math.round(state.canvas.w - margin - x1)));
}

// 把选中的名字变成上台素材：descriptors 交给 physics.stageActors，entities/mounts 交给画面。
// 第二副起走 cloneCharacter：零件号加 #2/#3，链路/关节/操纵点/三杆绑定一起换号，两副互不污染。
export function planStaged(names, current = null) {
  const chars = (names || []).map(n => current?.name === n ? current : findChar(n)).filter(Boolean).slice(0, MAX_STAGED);
  if (!chars.length) return null;
  const descriptors = [];
  const entities = [];
  const mounts = [];
  const tally = new Map();                             // 模块5：同一成品可以再来一副，第 2 份在台面上叫「名·2」
  chars.forEach((c, slot) => {
    const nth = (tally.get(c.name) || 0) + 1;
    tally.set(c.name, nth);
    let one = c;
    if (slot > 0) one = cloneCharacter(c, { name: c.name, slot: slot + 1, shift: sideShift(c.parts) });
    const a = assemblyFromCharacter(one);
    descriptors.push({
      name: nth > 1 ? `${c.name}·${nth}` : c.name, entities: a.entities, mounts: a.mounts,
      rods: one.rods, characterId: one.id, slot,
    });
    entities.push(...a.entities);
    mounts.push(...a.mounts);
  });
  return { descriptors, entities, mounts, missing: (names || []).filter(n => !chars.some(c => c.name === n)) };
}

export const ARCHIVE_KEY = KEY;
