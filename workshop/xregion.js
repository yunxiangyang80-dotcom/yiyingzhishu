// 摄像头操纵的显示投影。幕布上的操纵点与特写里的指尖各用自己的显示坐标。
// 线条连接这两个坐标，仅用于视觉对应。物理杆长、杆头和手势输入均由原本的操纵系统维护。
// 全屏画布独立于演出 SVG，既能跨过两个区域的边界，也不会被录制。
import * as ph from './physics.js';
import { ROD_SLOTS } from './character.js';
import { isRodsEnabled } from './timeline.js';

const colors = { main: ROD_SLOTS.main.color, left: ROD_SLOTS.subA.color, right: ROD_SLOTS.subB.color };
const KEY = 'piying2.xregion';

let cv = null;
let on = true;
let payload = [];               // [{slot, roles:[{x, y, side, pieceId, bound, held}]}]：页面 CSS 像素
let held = new Set();           // 这一拍真正画成直杆的「件号|杆别」：render.js 据此把那根暗杆让开
export const holdsRod = (pieceId, side) => held.has(`${pieceId}|${side}`);

function ensureCanvas() {
  if (cv && cv.isConnected) return cv;
  cv = document.getElementById('xregion');
  if (!cv) {
    cv = document.createElement('canvas');
    cv.id = 'xregion';
    cv.setAttribute('aria-hidden', 'true');
    document.body.appendChild(cv);
  }
  return cv;
}

function fitPixelRatio() {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(innerWidth * dpr), h = Math.round(innerHeight * dpr);
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

function deckVisible() {
  return document.body.classList.contains('deck-on') && !!document.getElementById('canvas');
}

function rootOnScreen(svg, g) {
  // 自定义操纵点跟随零件的可见变换，包含翻面、离幕缩放和演出中的随动。
  const part = svg.querySelector(`#layer-pieces [data-entity-id="${CSS.escape(g.pieceId)}"]`);
  if (g.local && part) {
    const matrix = part.getScreenCTM();
    if (matrix) return new DOMPoint(...g.local).matrixTransform(matrix);
  }
  const matrix = (part?.parentElement || svg).getScreenCTM();
  return matrix ? new DOMPoint(g.x1, g.y1).matrixTransform(matrix) : null;
}

export function draw(geoms) {
  if (!ensureCanvas()) return;
  const wasVisible = held.size > 0;
  held.clear();
  // PART G §2：设置里的「操纵杆」开关是这一层的总闸。关掉它，舞台暗杆、跨区域彩线、杆根节点一起收，
  // 但物理操纵与手势识别照旧运行（这一层只是显示投影，不参与解算）。
  if (!on || !isRodsEnabled() || !payload.length || !deckVisible()) {
    if (wasVisible) cv.getContext('2d').clearRect(0, 0, innerWidth, innerHeight);
    return;
  }
  const svg = document.getElementById('canvas');
  const stage = document.getElementById('stage').getBoundingClientRect();
  const rect = svg.getBoundingClientRect();
  const bounds = { left: Math.max(stage.left, rect.left), right: Math.min(stage.right, rect.right),
    top: Math.max(stage.top, rect.top), bottom: Math.min(stage.bottom, rect.bottom) };
  const rods = geoms ?? ph.liveRodGeom();
  const grabs = new Map(ph.grabsInfo().map(grip => [grip.id, grip]));
  const ctx = fitPixelRatio();
  ctx.clearRect(0, 0, innerWidth, innerHeight);
  ctx.save();
  ctx.lineCap = 'round';
  for (const hand of payload) {
    for (const finger of hand.roles) {
      if (!finger.bound || !finger.inView) continue;
      const rod = rods.find(g => g.slot === hand.slot && g.side === finger.side && g.pieceId === finger.pieceId);
      const grip = rod && grabs.get(rod.pieceId);
      if (!grip) continue;
      const root = rootOnScreen(svg, rod);
      if (!root || !Number.isFinite(root.x) || !Number.isFinite(root.y)
          || root.x < bounds.left || root.x > bounds.right || root.y < bounds.top || root.y > bounds.bottom) continue;
      const dx = finger.x - root.x, dy = finger.y - root.y;
      const length = Math.hypot(dx, dy);
      if (length < 1) continue;
      const end = Math.max(0, 1 - finger.radius / length);
      const color = colors[finger.side];
      const beyond = grip.rodLen > 0 ? Math.max(0, (grip.radial - grip.rodLen) / grip.rodLen) : 0;
      // PART G §1：指尖超出实际可达范围时只用「这条线变暗」来表达差多少，不折线、不加中间节点。
      ctx.globalAlpha = finger.held ? .47 : Math.max(.4, .95 - beyond * .55);
      ctx.strokeStyle = color;
      ctx.lineWidth = 3.2 + finger.energy * .65;
      ctx.beginPath();
      ctx.moveTo(root.x, root.y);
      ctx.lineTo(root.x + dx * end, root.y + dy * end);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(root.x, root.y, 5.3, 0, Math.PI * 2);
      ctx.lineWidth = 1.7;
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = '#fff1d7';
      ctx.stroke();
      held.add(`${rod.pieceId}|${rod.side}`);
    }
  }
  ctx.restore();
}

// 手势层每一拍把「真正画出来的指尖」交过来；空数组＝这一拍没有手，线全部撤掉
export function sync(hands) {
  payload = Array.isArray(hands) ? hands : [];
  draw();
}
export const isOn = () => on;
// 探针取证用的只读钩子：这一帧交给连线层的指尖端点（页面 CSS 像素），产品自己不读它
export const peek = () => payload;

function syncBtn() {
  const b = document.getElementById('xregion-toggle');
  if (!b) return;
  b.textContent = on ? '杆线' : '藏杆线';
  b.title = '切换指尖到皮影操纵点的显示投影。实际杆长由操纵系统保持。';
  b.setAttribute('aria-pressed', String(on));
}

export function bindXRegion() {
  let saved = true;
  try { saved = localStorage.getItem(KEY) !== '0'; } catch {}
  on = saved;
  const b = document.getElementById('xregion-toggle');
  if (b) b.onclick = () => { on = !on; try { localStorage.setItem(KEY, on ? '1' : '0'); } catch {} syncBtn(); draw(); };
  syncBtn();
  ensureCanvas();
  const relayout = () => draw();
  window.addEventListener('resize', relayout);
  window.addEventListener('scroll', relayout, true);
  if (window.ResizeObserver) {
    const ro = new ResizeObserver(relayout);
    for (const id of ['stage', 'deck-hand', 'canvas']) { const n = document.getElementById(id); if (n) ro.observe(n); }
  }
  relayout();
}
