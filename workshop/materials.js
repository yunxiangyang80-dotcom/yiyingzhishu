// PART 04 §3「我的素材」：把「上传一次就只留在画布上」的旧路子接上一条能复用的素材库。
// 分工照 vault.js 那条硬规矩：图本体（dataURL）进 IndexedDB 的 blobs 仓，key 前缀 mat:；
//   localStorage 只留一份不含图的索引（piying2.materials.v1），列表要同步可读、几十条也就几 KB。
// 「删除素材不得破坏已保存角色」在这套结构里是天然成立的：零件的 entity.src 自带一份图，
//   存档本来就自给自足。这里只负责如实说出「谁用过它」，让人删之前心里有数。

import * as vault from './vault.js';
import * as archive from './archive.js';
import { state } from './store.js';

export const INDEX_KEY = 'piying2.materials.v1';
export const assetKey = id => `mat:${id}`;
export const RASTER_MAX = 260;              // 与旧「上传零件图」同一把尺子：图越大，存档越容易被撑爆
export const MAX_FILE = 4 * 1024 * 1024;    // 原始文件上限
export const MAX_STORED = 900_000;          // 入库后 dataURL 字符数上限（约 660KB 二进制）
export const MAX_GIF = 800 * 1024;          // 动图不重采样（一采样就只剩首帧），所以另给一条更严的线
export const MAX_ITEMS = 40;

const KIND_BY_TYPE = new Map([
  ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp'],
  ['image/gif', 'gif'], ['image/svg+xml', 'svg'],
]);
const KIND_BY_EXT = new Map([['png', 'png'], ['jpg', 'jpg'], ['jpeg', 'jpg'], ['webp', 'webp'], ['gif', 'gif'], ['svg', 'svg']]);

export function listMaterials() {
  try {
    const raw = localStorage.getItem(INDEX_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter(x => x && x.id && x.name) : [];
  } catch { return []; }
}

function writeIndex(list) {
  try {
    localStorage.setItem(INDEX_KEY, JSON.stringify(list));
    return { ok: true };
  } catch (e) {
    const full = e && (e.name === 'QuotaExceededError' || e.code === 22);
    return { ok: false, error: full ? '这台浏览器的存档写不下了：先删掉几份不用的素材或影人' : '这台浏览器不许写入素材索引（无痕模式或权限被拦）' };
  }
}

const trim = s => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 24);
export const materialName = file => trim((file.name || '').replace(/\.[a-z0-9]+$/i, '')) || '未命名图';
const bytes = n => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);
export const materialBytes = dataUrl => Math.round(String(dataUrl || '').length * 3 / 4);
export const materialSizeText = rec => `${rec.w}×${rec.h} · ${bytes(rec.bytes)}`;

function fileKind(file) {
  const t = String(file.type || '').toLowerCase();
  if (KIND_BY_TYPE.has(t)) return KIND_BY_TYPE.get(t);
  const ext = String(file.name || '').split('.').pop().toLowerCase();
  return KIND_BY_EXT.get(ext) || null;
}

const readAsDataURL = file => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(r.result);
  r.onerror = () => rej(new Error('读不出这张图'));
  r.readAsDataURL(file);
});

const loadImage = async src => new Promise((res, rej) => {
  const img = new Image();
  img.onload = () => res(img);
  img.onerror = () => rej(new Error('这张图打不开'));
  img.src = src;
});

// SVG 是能被点开的文本，别人做的 SVG 里可能藏着脚本和外部链接。
// 造影台只画「这一块形状长什么样」，所以这里把脚本、事件属性、外链一律剪掉再入库。
export function sanitizeSvg(text) {
  const doc = new DOMParser().parseFromString(String(text), 'image/svg+xml');
  if (doc.querySelector('parsererror')) throw new Error('这个 SVG 文件读不出合法的图形');
  doc.querySelectorAll('script, foreignObject, iframe, embed, use').forEach(n => n.remove());
  // <style> 里往往是这张图自己的画法，整块删掉会让素材变成另一张图；
  //   真正会往外送东西的是 @import 与指向别处的 url()，只把这两样掐掉。
  for (const tag of doc.querySelectorAll('style')) {
    tag.textContent = String(tag.textContent)
      .replace(/@import[^;}]*/gi, '')
      .replace(/url\(\s*(["']?)(?:https?:|\/\/)[^)]*\1\s*\)/gi, 'none');
    if (!/[a-z][\w-]*\s*:/.test(tag.textContent)) tag.remove();   // 剪完只剩分号的空壳不必留在母本里
  }
  const walk = el => {
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      const value = attr.value.trim().toLowerCase();
      const external = (name === 'href' || name === 'xlink:href' || name === 'style')
        && /(https?:|\/\/|url\(|data:text\/html)/.test(value);
      if (name.startsWith('on') || external) el.removeAttribute(attr.name);
    }
    for (const child of el.children) walk(child);
  };
  walk(doc.documentElement);
  // 外链地址被剪掉之后，<image> 就只剩一个画不出东西的空壳，整颗拿走（带内部 base64 的仍然留着）
  doc.querySelectorAll('image, img').forEach(n => {
    if (!n.getAttribute('href') && !n.getAttribute('xlink:href')) n.remove();
  });
  doc.documentElement.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  return new XMLSerializer().serializeToString(doc.documentElement);
}

async function svgEntry(file) {
  const clean = sanitizeSvg(await file.text());
  const dataUrl = `data:image/svg+xml;utf8,${encodeURIComponent(clean)}`;
  const img = await loadImage(dataUrl);
  const w = Math.round(img.naturalWidth || 200);
  const h = Math.round(img.naturalHeight || 200);
  return { dataUrl, w, h, kind: 'svg' };
}

// 栅格图：等比缩到 RASTER_MAX 以内再入库。gif 重采样就只剩首帧，所以小 gif 原样留着、大的请人先压。
async function rasterEntry(file, kind) {
  const raw = await readAsDataURL(file);
  if (kind === 'gif') {
    if (file.size > MAX_GIF) throw new Error(`这张动图 ${bytes(file.size)} 太大：存进浏览器会撑爆存档，请先压到 ${bytes(MAX_GIF)} 以内`);
    const img = await loadImage(raw);
    return { dataUrl: raw, w: Math.round(img.naturalWidth), h: Math.round(img.naturalHeight), kind };
  }
  const img = await loadImage(raw);
  const nw = img.naturalWidth || 1, nh = img.naturalHeight || 1;
  const s = Math.min(1, RASTER_MAX / Math.max(nw, nh));
  const w = Math.max(24, Math.round(nw * s));
  const h = Math.max(24, Math.round(nh * s));
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  cv.getContext('2d').drawImage(img, 0, 0, w, h);
  const webp = cv.toDataURL('image/webp', 0.86);
  const dataUrl = webp.startsWith('data:image/webp') ? webp : cv.toDataURL('image/png');
  return { dataUrl, w, h, kind: webp.startsWith('data:image/webp') ? 'webp' : 'png' };
}

// 主入口：校验 → 归一化 → 图进 IndexedDB → 索引进 localStorage。任何一步不成都返回一句人话。
export async function addMaterial(file) {
  if (!file) return { ok: false, error: '没有选到文件' };
  const kind = fileKind(file);
  if (!kind) return { ok: false, error: `「${materialName(file)}」不是支持的图：请传 PNG / JPG / WEBP / GIF / SVG` };
  if (file.size > MAX_FILE) return { ok: false, error: `这张图 ${bytes(file.size)} 超过 ${bytes(MAX_FILE)}：请先缩小再传` };
  const list = listMaterials();
  if (list.length >= MAX_ITEMS) return { ok: false, error: `素材已有 ${list.length} 张（上限 ${MAX_ITEMS}）：先删掉不用的再传` };
  let entry;
  try {
    entry = kind === 'svg' ? await svgEntry(file) : await rasterEntry(file, kind);
  } catch (e) {
    return { ok: false, error: `${materialName(file)}：${e.message || '这张图读不出来'}` };
  }
  if (!entry.w || !entry.h) return { ok: false, error: `${materialName(file)}：这张图没有有效的尺寸` };
  if (entry.dataUrl.length > MAX_STORED) {
    return { ok: false, error: `${materialName(file)} 处理后仍有 ${bytes(materialBytes(entry.dataUrl))}：换一张小一点的图` };
  }
  const id = `mat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const stored = await vault.putAsset(assetKey(id), entry.dataUrl);
  if (!stored.ok) return { ok: false, error: stored.error || '这张图存不进这台浏览器' };
  const rec = { id, name: materialName(file), kind, w: entry.w, h: entry.h,
    bytes: materialBytes(entry.dataUrl), addedAt: Date.now(), used: 0 };
  const next = [...list, rec];
  const written = writeIndex(next);
  if (!written.ok) { await vault.delAsset(assetKey(id)); return written; }
  return { ok: true, rec, dataUrl: entry.dataUrl };
}

export async function getMaterialData(id) {
  return (await vault.getAsset(assetKey(id))) || null;
}

// 谁用过这张图：零件上留了 material 号，改名删除前先扫一遍存档与当前台面，把话说清楚。
export function materialReferrers(id) {
  const names = new Set();
  if (state.entities.some(e => e.material === id)) names.add('当前造影台');
  for (const c of archive.listCharacters()) {
    const model = archive.getCharacterModel(c.name);
    if ((model?.parts || []).some(p => p.material === id)) names.add(c.name);
  }
  return [...names];
}

export async function removeMaterial(id) {
  const list = listMaterials();
  const at = list.findIndex(m => m.id === id);
  if (at < 0) return { ok: false, error: '这张素材已经不在了' };
  const r = await vault.delAsset(assetKey(id));
  if (!r.ok) return r;
  const next = list.filter((_, i) => i !== at);
  return writeIndex(next);
}

export function renameMaterial(id, name) {
  const list = listMaterials();
  const at = list.findIndex(m => m.id === id);
  if (at < 0) return { ok: false, error: '这张素材已经不在了' };
  const clean = trim(name);
  if (!clean) return { ok: false, error: '名字不能是空的' };
  const next = [...list];
  next[at] = { ...next[at], name: clean };
  return { ...writeIndex(next), rec: next[at] };
}

export function bumpUsage(id) {
  const list = listMaterials();
  if (!list.some(m => m.id === id)) return;
  writeIndex(list.map(m => (m.id === id ? { ...m, used: (m.used || 0) + 1 } : m)));
}

// 由素材记录生成一个零件：图自带在 src 里（删了素材也不影响已保存角色），
// 另外留一个 material 号，供「谁用过这张图」这一句提示查证。
export function entityFromMaterial(rec, dataUrl, x, y) {
  const w = Math.max(24, rec.w), h = Math.max(24, rec.h);
  return {
    id: `${rec.id}-${Math.random().toString(36).slice(2, 6)}`,
    name: rec.name, category: 'custom', kind: 'custom', material: rec.id,
    src: dataUrl, fill: null, x, y, w, h, rot: 0,
    anchors: [
      { id: 'edge-n', lx: 0, ly: -h / 2 },
      { id: 'edge-s', lx: 0, ly: h / 2 },
      { id: 'edge-w', lx: -w / 2, ly: 0 },
      { id: 'edge-e', lx: w / 2, ly: 0 },
    ],
  };
}
