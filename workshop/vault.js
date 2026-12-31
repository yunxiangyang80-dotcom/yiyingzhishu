// 模块6「我的影坊」的存储层：只搬「大个头」，不动角色存档。
// 分工是硬的：localStorage 继续只放成品的小型结构化数据（archive.js 的 `piying2.characters.v1` 键名与格式一字不改），
// 而演出键帧（一段几十秒就是几百 KB）与导出的 mp4 一律进 IndexedDB——
// 把视频 Base64 塞进 localStorage 会当场顶穿配额，还会让每次读写存档都拖着几 MB 字符串。
// 索引（名字/时长/时间戳）留在 localStorage 的小数组里，列表渲染不必先开库。

const DB_NAME = 'piying2.vault';
const DB_VER = 1;
const S_CLIPS = 'clips';      // perfId → 键帧整包（timeline.getClip() 的原样）
const S_BLOBS = 'blobs';      // perfId → Blob：导出的 mp4、以后要留的素材图
const INDEX_KEY = 'piying2.performances.v1';

let dbPromise = null;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((res, rej) => {
    if (!('indexedDB' in self)) { rej(new Error('IndexedDBUnavailable')); return; }
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(S_CLIPS)) db.createObjectStore(S_CLIPS);
      if (!db.objectStoreNames.contains(S_BLOBS)) db.createObjectStore(S_BLOBS);
    };
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error || new Error('IndexedDBOpenFailed'));
    req.onblocked = () => rej(new Error('IndexedDBBlocked'));
  });
  return dbPromise;
}

async function run(store, mode, act) {
  const db = await open();
  return new Promise((res, rej) => {
    const tx = db.transaction(store, mode);
    tx.oncomplete = () => res(tx.__out);
    tx.onerror = () => rej(tx.error || new Error('IndexedDBTxFailed'));
    tx.onabort = () => rej(tx.error || new Error('IndexedDBAborted'));
    act(tx.objectStore(store), v => { tx.__out = v; });
  });
}

const get = (store, key) => run(store, 'readonly', (os, done) => { os.get(key).onsuccess = e => done(e.target.result); });
const put = (store, value, key) => run(store, 'readwrite', (os, done) => { os.put(value, key).onsuccess = e => done(e.target.result ?? key); });
const del = (store, key) => run(store, 'readwrite', os => { os.delete(key); });

// —— 我的演出：小索引在 localStorage，大键帧在 IndexedDB ——

function readIndex() {
  try {
    const raw = localStorage.getItem(INDEX_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter(x => x && x.id) : [];
  } catch { return []; }
}

function writeIndex(list) {
  try {
    localStorage.setItem(INDEX_KEY, JSON.stringify(list));
    return { ok: true };
  } catch (e) {
    const full = e && (e.name === 'QuotaExceededError' || e.code === 22);
    return { ok: false, error: full ? '浏览器存储已满：删掉几场旧演出再存' : '这台浏览器不许写入存档（无痕模式或权限被拦）' };
  }
}

export function listPerformances() {
  return readIndex().slice().sort((a, b) => (b.at || 0) - (a.at || 0));
}

export function perfId() { return `perf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`; }

// 存一场演出：键帧先落库，目录后写——大件没存下就不该在「我的演出」里挂一行读不回东西的死条目
export async function savePerformance(rec) {
  if (!rec || !rec.id) return { ok: false, error: '这场演出没有编号' };
  const list = readIndex().filter(x => x.id !== rec.id);
  const row = {
    id: rec.id, name: rec.name || '未命名演出', at: rec.at || Date.now(),
    duration: Number(rec.duration) || 0, keys: Number(rec.keys) || 0, hasVideo: !!rec.hasVideo,
    roster: Array.isArray(rec.roster) ? rec.roster.slice(0, 4) : [],   // 当时台上是哪几副：回放要按同一批角色重演
  };
  try {
    if (rec.clip) await put(S_CLIPS, rec.clip, rec.id);
  } catch (e) {
    return { ok: false, error: quotaHint(e) };
  }
  list.push(row);
  const w = writeIndex(list.slice(-40));                 // 只留最近 40 场的目录，免得索引自己长成负担
  return w.ok ? { ok: true, perf: row } : w;
}

export async function loadPerformance(id) {
  try { return await get(S_CLIPS, id) || null; } catch { return null; }
}

export async function renamePerformance(id, name) {
  const list = readIndex();
  const row = list.find(x => x.id === id);
  if (!row) return { ok: false, error: '这场演出不存在' };
  row.name = String(name || '').trim() || row.name;
  return writeIndex(list);
}

export async function deletePerformance(id) {
  writeIndex(readIndex().filter(x => x.id !== id));
  try { await del(S_CLIPS, id); await del(S_BLOBS, id); } catch { /* 库里本来就没有＝已删 */ }
  return { ok: true };
}

// —— 导出成片：Blob 直接进库，绝不转 Base64 ——

function quotaHint(e) {
  const full = e && (e.name === 'QuotaExceededError' || e.name === 'NotSupportedError' || e.code === 22 || e.code === 20);
  return full ? '这台浏览器的存储空间不够：先删掉几场旧演出或旧素材' : '素材没能存进这台浏览器（存储被拦或已关闭）';
}

export async function putVideo(id, blob) {
  try {
    await put(S_BLOBS, blob, id);
    const list = readIndex();
    const row = list.find(x => x.id === id);
    if (row) { row.hasVideo = true; writeIndex(list); }
    return { ok: true };
  } catch (e) { return { ok: false, error: quotaHint(e) }; }
}

export async function getVideo(id) {
  try { return await get(S_BLOBS, id) || null; } catch { return null; }
}

// 回放/预览用：object URL 由调用方 revoke，库里存的始终是二进制本体
export async function videoURL(id) {
  const blob = await getVideo(id);
  return blob ? URL.createObjectURL(blob) : null;
}

// —— 素材（以后放上传的图/音效也走这一条，不进 localStorage）——

export async function putAsset(key, value) {
  try { await put(S_BLOBS, value, `asset:${key}`); return { ok: true }; } catch (e) { return { ok: false, error: quotaHint(e) }; }
}
export async function getAsset(key) {
  try { return await get(S_BLOBS, `asset:${key}`) || null; } catch { return null; }
}
// PART 04 §3：删素材要能把母本一起清掉，不然「我的素材」越删越占地方
export async function delAsset(key) {
  try { await del(S_BLOBS, `asset:${key}`); return { ok: true }; } catch (e) { return { ok: false, error: quotaHint(e) }; }
}

export async function usage() {
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const e = await navigator.storage.estimate();
      return { ok: true, used: e.usage || 0, quota: e.quota || 0 };
    }
  } catch { /* 报不出来不影响功能 */ }
  return { ok: false, used: 0, quota: 0 };
}

// 库是否可用：留影面板用它决定「存不进」的提示文案，不弹窗、不打断演。
export async function available() {
  try { await open(); return true; } catch { return false; }
}
