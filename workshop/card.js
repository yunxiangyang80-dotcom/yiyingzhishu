// PART 05 §4：品牌作品卡 + 影人缩略图 + 「我的影笺」收藏位。
// 这一支只管「把一份真实保存的创作画成一张能转出去的图」，不碰演影物理、不碰存档结构：
//   角色数据一律从 archive 的 v2 角色实例读（parts/links），零件的图与颜色就是它保存时那一份。
// 成片里不许出现编辑框、关节标记、操纵杆、按钮——这里根本没有那些节点，画的是件本身。

import { SHAPE_BY_ID, SHAPE_BOX, SHAPE_DEFAULT_FILL } from './shapes.js';
import { assemblyFromCharacter } from './character.js';
import * as vault from './vault.js';
import { OFFICIAL_MERCH, officialPresetModels } from './parts-catalog.js';

export const CARD_W = 1080;
export const CARD_H = 1440;
export const CARD_INDEX = 'piying2.cards.v1';
export const CARD_MAX = 30;            // 一张 1080×1440 的 PNG 不小：影笺只留最近这些张，旧的自己让位
const LOGO_SRC = 'assets/brand/logo.svg';

// 背景纹样资源配置：正式纹样到位后把 url 填进来即可，卡片自动改用纹样（读不到文件仍回落纯色）。
// 背景纹样资源：PART 05 的三套正式纹样（《纹样 皮影.ai》直出）按色系对号入座，卡片背景即用它。
// 「墨青」是界面自用色、官方没有对应纹样，所以 pattern 仍为 null → 走纯色＋同色系几何回落，绝不拿别套纹样冒充。
export const CARD_BGS = [
  { id: 'red', name: '朱红', value: '#e2513b', deep: '#b8392a', pattern: 'assets/brand/pattern/tile-vermilion-cloud.png' },
  { id: 'yellow', name: '暖黄', value: '#f4c456', deep: '#c8862f', pattern: 'assets/brand/pattern/tile-warm-gold.png' },
  { id: 'teal', name: '青绿', value: '#259c8a', deep: '#1a6f63', pattern: 'assets/brand/pattern/tile-teal-trefoil.png' },
  { id: 'ink', name: '墨青', value: '#2c4a45', deep: '#1b302c', pattern: null },
];
export const CARD_INK = '#fffaf1';

const sleep = ms => new Promise(r => setTimeout(r, ms));

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

const imgCache = new Map();
function loadImg(src) {
  if (!src) return Promise.resolve(null);
  if (imgCache.has(src)) return imgCache.get(src);
  const p = new Promise(res => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => res(null);
    img.src = src;
  });
  imgCache.set(src, p);
  return p;
}

// 零件的绘制几何与 render.js 的 SVG 完全同一条：translate(x,y) → rotate(rot) → 镜像 → 按 w/h 铺图或铺路径
async function drawParts(ctx, parts, box) {
  const xs = [], ys = [];
  for (const p of parts) { xs.push(p.x, p.x); ys.push(p.y, p.y); }
  const b = parts.reduce((acc, p) => {
    const r = Math.hypot(p.w, p.h) / 2;
    return { x0: Math.min(acc.x0, p.x - r), x1: Math.max(acc.x1, p.x + r), y0: Math.min(acc.y0, p.y - r), y1: Math.max(acc.y1, p.y + r) };
  }, { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity });
  const s = Math.min(box.w / (b.x1 - b.x0 || 1), box.h / (b.y1 - b.y0 || 1));
  const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
  ctx.save();
  ctx.translate(box.x + box.w / 2, box.y + box.h / 2);
  ctx.scale(s, s);
  ctx.translate(-cx, -cy);
  for (const p of parts) {
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate((p.rot || 0) * Math.PI / 180);
    if (p.mirrored) ctx.scale(-1, 1);
    ctx.globalAlpha = Number.isFinite(p.opacity) ? p.opacity : 1;
    if (p.shape && SHAPE_BY_ID.has(p.shape)) {
      const def = SHAPE_BY_ID.get(p.shape);
      const path = new Path2D(def.d);
      ctx.scale(p.w / SHAPE_BOX, p.h / SHAPE_BOX);
      ctx.fillStyle = p.fill || SHAPE_DEFAULT_FILL;
      ctx.fill(path, def.rule || 'nonzero');
    } else if (p.src) {
      const img = await loadImg(p.src);
      if (img) ctx.drawImage(img, -p.w / 2, -p.h / 2, p.w, p.h);
    }
    ctx.restore();
  }
  ctx.restore();
  return { scale: s };
}

// 影人缩略图：卡片网格用，方形、透明底（素材卡与影人卡读同一份 IndexedDB 口径）
export async function characterThumb(character, size = 320) {
  if (!character) return null;
  const a = assemblyFromCharacter(character);
  if (!a.entities.length) return null;
  const cv = document.createElement('canvas');
  cv.width = size; cv.height = size;
  const ctx = cv.getContext('2d');
  await drawParts(ctx, a.entities, { x: size * .06, y: size * .06, w: size * .88, h: size * .88 });
  return cv.toDataURL('image/png');
}

// PART 06 §3：判「是不是没改过的官方预设」不看角色名（名字能被复制、改名顶掉），看创作内容本身：
//   把每套出厂预设现生成一份，与这份存档逐件比 id／图／色／位姿——位置也算，挪过一笔就是再创作，走 DIY 纹样卡。
function untouchedOfficialId(character) {
  if (!character || !Array.isArray(character.parts) || !character.parts.length) return null;
  const sig = list => (list || []).map(e => [e.id, e.src || e.shape || '', e.fill || '', Math.round(e.x), Math.round(e.y), Math.round(e.rot || 0), Math.round(e.w), Math.round(e.h)].join('|')).sort().join(';');
  const mine = sig(assemblyFromCharacter(character).entities);
  if (!mine) return null;
  for (const off of officialPresetModels()) { if (sig(assemblyFromCharacter(off.model).entities) === mine) return off.id; }
  return null;
}
export const isOfficialUntouched = character => !!untouchedOfficialId(character);

// 作品卡：竖版 1080×1440。角色取自传入的那份 v2 实例（不是当前台面缓冲），所以「已保存的作品」和卡片一定对得上。
export async function renderWorkCard({ character, title, author, bg = 'red', note } = {}) {
  if (!character || !Array.isArray(character.parts) || !character.parts.length) return null;   // 没影人就明说画不出（调用方有友好文案），不把 null 捅进 assemblyFromCharacter
  const spec = CARD_BGS.find(b => b.id === bg) || CARD_BGS[0];
  const cv = document.createElement('canvas');
  cv.width = CARD_W; cv.height = CARD_H;
  const ctx = cv.getContext('2d');

  // PART 06 §2：原封未动的官方预设优先用已设计完成的文创原图当卡面——保持原图版式／比例／色彩，不重排不重绘（contain 居中，一个像素都不裁）。
  //   文创文件不在位（今晚的实情）＝这张卡根本没得画，直接落到下面的 DIY 纹样流程，不拿参考条裁切、不生成替代设计。
  const offId = untouchedOfficialId(character);
  const merch = offId && OFFICIAL_MERCH[offId] ? await loadImg(OFFICIAL_MERCH[offId].art) : null;
  if (merch) {
    ctx.fillStyle = CARD_INK;
    ctx.fillRect(0, 0, CARD_W, CARD_H);
    const mw = merch.naturalWidth || merch.width, mh = merch.naturalHeight || merch.height;
    const ms = Math.min(CARD_W / mw, CARD_H / mh);
    ctx.drawImage(merch, (CARD_W - mw * ms) / 2, (CARD_H - mh * ms) / 2, mw * ms, mh * ms);
    cv.cardKind = 'merch';
    cv.cardOfficial = offId;
    return cv;
  }
  cv.cardKind = 'diy';
  cv.cardOfficial = offId || null;

  ctx.fillStyle = spec.value;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  // 纹样位（正式纹样到位前是品牌纯色 + 一层同色系几何，不冒充团队原创图案）
  let pattern = null;
  if (spec.pattern) pattern = await loadImg(spec.pattern);
  if (pattern) {
    ctx.save();
    ctx.globalCompositeOperation = "multiply";
    ctx.globalAlpha = .9;
    const pw = pattern.naturalWidth || pattern.width || 1089, ph = pattern.naturalHeight || pattern.height || 2016;
    const sc = Math.max(CARD_W / pw, CARD_H / ph);
    const dw = pw * sc, dh = ph * sc;
    ctx.drawImage(pattern, (CARD_W - dw) / 2, (CARD_H - dh) / 2, dw, dh);
    ctx.restore();
  } else {
    ctx.save();
    ctx.globalAlpha = .12;
    ctx.strokeStyle = CARD_INK;
    ctx.lineWidth = 6;
    for (let i = -2; i < 9; i++) { ctx.beginPath(); ctx.moveTo(i * 180, 0); ctx.lineTo(i * 180 + 620, CARD_H); ctx.stroke(); }
    ctx.restore();
  }
  // 底部压一道深色，字与影人都站得住
  const grad = ctx.createLinearGradient(0, CARD_H * .55, 0, CARD_H);
  grad.addColorStop(0, 'rgba(0,0,0,0)');
  grad.addColorStop(1, 'rgba(0,0,0,.28)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, CARD_H * .55, CARD_W, CARD_H * .45);

  // 影窗框：卡片里那一小块「幕」
  const win = { x: 96, y: 250, w: CARD_W - 192, h: 780 };
  ctx.save();
  roundRect(ctx, win.x, win.y, win.w, win.h, 34);
  ctx.fillStyle = 'rgba(255,250,241,.94)';
  ctx.fill();
  ctx.lineWidth = 8;
  ctx.strokeStyle = spec.deep;
  ctx.stroke();
  ctx.clip();
  ctx.restore();

  const a = assemblyFromCharacter(character);
  if (a.entities.length) {
    ctx.save();
    roundRect(ctx, win.x + 14, win.y + 14, win.w - 28, win.h - 28, 26);
    ctx.clip();
    await drawParts(ctx, a.entities, { x: win.x + 40, y: win.y + 40, w: win.w - 80, h: win.h - 80 });
    ctx.restore();
  } else {
    ctx.fillStyle = '#8a7a6c';
    ctx.font = '600 40px system-ui';
    ctx.textAlign = 'center';
    ctx.fillText('这份作品还没有零件', CARD_W / 2, win.y + win.h / 2);
  }

  // 顶部品牌 LOGO（正式资产原图，不重绘）
  const logo = await loadImg(LOGO_SRC);
  if (logo) {
    const lw = 430, lh = Math.round(lw * (logo.naturalHeight / (logo.naturalWidth || 1)) || 130);
    ctx.drawImage(logo, (CARD_W - lw) / 2, 74, lw, lh);
  } else {
    ctx.fillStyle = CARD_INK;
    ctx.font = '800 64px system-ui';
    ctx.textAlign = 'center';
    ctx.fillText('一影知蜀', CARD_W / 2, 150);
  }

  // 作品名 / 创作者 / 说明
  ctx.textAlign = 'center';
  ctx.fillStyle = CARD_INK;
  ctx.font = '800 76px system-ui';
  ctx.fillText(String(title || character.name || '未命名作品').slice(0, 14), CARD_W / 2, win.y + win.h + 108);
  ctx.font = '500 38px system-ui';
  ctx.fillStyle = 'rgba(255,250,241,.86)';
  const by = String(author || '').trim();
  ctx.fillText(by ? `创作者 · ${by.slice(0, 14)}` : '一影知蜀 · 我的皮影作品', CARD_W / 2, win.y + win.h + 166);
  if (note) {
    ctx.font = '400 30px system-ui';
    ctx.fillText(String(note).slice(0, 26), CARD_W / 2, win.y + win.h + 216);
  }
  ctx.font = '500 26px system-ui';
  ctx.fillStyle = 'rgba(255,250,241,.7)';
  ctx.fillText(`${a.entities.length} 件 · 本机创作 · ${new Date().toLocaleDateString('zh-CN')}`, CARD_W / 2, CARD_H - 46);
  return cv;
}

function toBlob(cv, type = 'image/png') {
  return new Promise(res => cv.toBlob(b => res(b), type));
}

export async function downloadCanvas(cv, name) {
  const blob = await toBlob(cv);
  if (!blob) return { ok: false, error: '这台浏览器不让生成图片文件' };
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${String(name || '作品卡').replace(/[\\/:*?"<>|]/g, '')}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return { ok: true };
}

// —— 我的影笺：卡片图进 IndexedDB，索引进 localStorage 的小数组（和「我的演出」一个口径）——

function readCards() {
  try {
    const raw = localStorage.getItem(CARD_INDEX);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter(x => x && x.id) : [];
  } catch { return []; }
}

function writeCards(list) {
  try {
    localStorage.setItem(CARD_INDEX, JSON.stringify(list));
    return { ok: true };
  } catch (e) {
    const full = e && (e.name === 'QuotaExceededError' || e.code === 22);
    return { ok: false, error: full ? '这台浏览器的存储满了：删掉几张旧影笺再存' : '影笺没能写进这台浏览器' };
  }
}

export function listCards() {
  return readCards().slice().sort((a, b) => (b.at || 0) - (a.at || 0));
}

// 画好的一张 canvas 存进影笺：界面是「先预览、再决定存不存」，所以入库和生成拆成两步
export async function putCard(cv, { character, title, author, bg, motif }) {
  const blob = await toBlob(cv);
  if (!blob) return { ok: false, error: '这张影笺没能生成' };
  const id = `card-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const put = await vault.putAsset(`card:${id}`, blob);
  if (!put.ok) return put;
  const list = readCards();
  const card = { ...(motif ? { setVersion: 1, motif } : {}), id, at: Date.now(), title: String(title || character.name || '未命名作品').slice(0, 24),
    author: String(author || '').slice(0, 16), bg, charId: character.id || null, charName: character.name || '' };
  list.push(card);
  const w = writeCards(list.slice(-CARD_MAX));
  return w.ok ? { ok: true, card } : w;
}

export async function saveCard(args) {
  const cv = await renderWorkCard(args);
  if (!cv) return { ok: false, error: '这张卡没画出来：那份创作的内容读不回来' };   // PART 06：renderWorkCard 现在对「没有影人」明说画不出，别在这里 null.toDataURL 抛断
  const r = await putCard(cv, args);
  return r.ok ? { ...r, preview: cv.toDataURL('image/png') } : r;
}

export async function cardBlobURL(id) {
  const blob = await vault.getAsset(`card:${id}`);
  return blob ? URL.createObjectURL(blob) : null;
}

export async function deleteCard(id) {
  writeCards(readCards().filter(c => c.id !== id));
  await vault.delAsset(`card:${id}`);
  return { ok: true };
}

// 影人缩略图：按角色编号存一份，界面缺图时才补画（旧成品第一次进「留影」也能长出封面）
export async function thumbFor(character) {
  if (!character) return null;
  const key = `thumb:${character.id || character.name}`;
  const cached = await vault.getAsset(key);
  if (cached) return cached;
  const data = await characterThumb(character);
  if (data) await vault.putAsset(key, data);
  return data;
}

export async function dropThumb(character) {
  if (!character) return;
  await vault.delAsset(`thumb:${character.id || character.name}`);
}

// 生成一张卡要跑异步取图与逐件绘制；探针与界面都要等它，这里给一个带超时的等待
export async function withTimeout(p, ms = 8000) {
  return Promise.race([p, sleep(ms).then(() => null)]);
}
