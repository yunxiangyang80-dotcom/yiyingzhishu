// 幕布转场与影窗背景（stage-curtain）：登台/返回组装之间的开合幕 + v1 感觉的透光幕布底。
// 铁律：纯渲染层。不进 pose keys、不进导出（recorder 把两层当覆盖层清空）、不影响物理时钟与录制节奏。
// 转场期间真用户输入禁用（svg pointer-events:none + events.js 对 isTrusted 事件让路），合成探针事件不受影响。
// 幕布与光的数值口径取自 8b5ca6c2 index_snapshot.html paintStage()：幕布底 #f3e7cd、灯光 #fff2d6、
// 灯位 (0.5, 0.46)、光晕 62 档、织纹 multiply 淡铺、四角压暗 rgba(48,32,14,.19)。
import { state, subscribe } from './store.js';

const NS = 'http://www.w3.org/2000/svg';
const DUR = 850;                                   // 单程 ≤1s（交付要求）
const SCREEN = '#f3e7cd', LIGHT = '#fff2d6', EDGE = '#6d5533';
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const mk = (tag, attrs = {}, parent) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (parent) parent.appendChild(n);
  return n;
};

let svg, bgLayer, bloomRect, curtainLayer, panelL, panelR;
let cur = 0;                                       // 0=合拢 1=拉开：组装态幕布隐藏但逻辑位=合拢，首次登台一定走动画
let anim = null;                                   // {to, t0, from, dur}
let shimmerRaf = 0;
let events = [];                                   // 转场起止事件（probe-curtain 的判据源）
const log = (name) => events.push({ name, at: Math.round(performance.now() * 10) / 10, mode: state.mode });

// —— 织纹瓦片：180px，定种子 PRNG，与 v1 weave 同配方（经纬线 + ±13 噪声），一次生成转 dataURL ——
function weaveTile() {
  const c = document.createElement('canvas');
  c.width = c.height = 180;
  const g = c.getContext('2d');
  const img = g.createImageData(180, 180);
  let s = 0x9e3779b9 >>> 0;
  const rnd = () => {                             // mulberry32：同一条纹两次开机一模一样
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let y = 0; y < 180; y++) for (let x = 0; x < 180; x++) {
    const i = (y * 180 + x) * 4;
    // 真机 GPU 光栅下 mix-blend-mode 会把兄弟 <image> 零件画黑，布纹改为低透明度深色线自带压暗效果
    const t = (x % 3 === 0 ? 13 : 0) + (y % 4 === 0 ? 9 : 0);
    const a = Math.max(4, Math.min(60, 12 + t + Math.round(rnd() * 10 - 5)));
    img.data[i] = 61; img.data[i + 1] = 48; img.data[i + 2] = 33; img.data[i + 3] = a;
  }
  g.putImageData(img, 0, 0);
  return c.toDataURL();
}

function build() {
  svg = document.getElementById('canvas');
  const defs = svg.querySelector('defs') || mk('defs', {}, svg);
  // PART 01 §3：演影档的舞台横条比 16:9 画布宽得多（1920 视口下左右各空出约 430px）。
  // 影窗按 meet 落位＝不拉伸不压扁原创皮影，代价是那两条空档。这里把灯底画到 viewBox 之外，
  // 演影时 #canvas 开 overflow:visible，空档就是幕布的连续延伸，而不是一屏无效留白；
  // 渐变全部改用 userSpaceOnUse 钉在灯位上，否则跟着放大的矩形跑，中间那圈光会整片洗白。
  const lamp = mk('radialGradient', { id: 'g-lamp', gradientUnits: 'userSpaceOnUse', cx: '960', cy: '497', r: '1500' }, defs);
  mk('stop', { offset: '0%', 'stop-color': '#f7ead0' }, lamp);      // 灯下最亮（v1 mix 口径）
  mk('stop', { offset: '38%', 'stop-color': SCREEN }, lamp);
  mk('stop', { offset: '100%', 'stop-color': '#d2c2a4' }, lamp);     // 边缘靠底色收暗，不靠叠白：亮到能当演出幕布，不糊成灰绿
  const bloom = mk('radialGradient', { id: 'g-bloom', gradientUnits: 'userSpaceOnUse', cx: '960', cy: '497', r: '900' }, defs);
  mk('stop', { offset: '0%', 'stop-color': LIGHT, 'stop-opacity': '0.34' }, bloom);
  mk('stop', { offset: '55%', 'stop-color': LIGHT, 'stop-opacity': '0.10' }, bloom);
  mk('stop', { offset: '100%', 'stop-color': LIGHT, 'stop-opacity': '0' }, bloom);
  const vig = mk('radialGradient', { id: 'g-vig', gradientUnits: 'userSpaceOnUse', cx: '960', cy: '540', r: '1650' }, defs);
  mk('stop', { offset: '0%', 'stop-color': '#30200e', 'stop-opacity': '0' }, vig);
  mk('stop', { offset: '100%', 'stop-color': '#30200e', 'stop-opacity': '0.13' }, vig);
  const weave = mk('pattern', { id: 'p-weave', width: '180', height: '180', patternUnits: 'userSpaceOnUse' }, defs);
  mk('image', { href: weaveTile(), width: '180', height: '180' }, weave);
  const fold = mk('pattern', { id: 'p-fold', width: '64', height: '1', patternUnits: 'userSpaceOnUse' }, defs);
  const fg = mk('linearGradient', { id: 'g-fold', x1: '0', x2: '64', y1: '0', y2: '0', gradientUnits: 'userSpaceOnUse' }, fold);
  mk('stop', { offset: '0%', 'stop-color': '#571a12' }, fg);
  mk('stop', { offset: '42%', 'stop-color': '#8a3524' }, fg);
  mk('stop', { offset: '100%', 'stop-color': '#571a12' }, fg);
  mk('rect', { width: '64', height: '1200', fill: 'url(#g-fold)' }, fold);
  const trim = mk('linearGradient', { id: 'g-trim', x1: '0', y1: '0', x2: '0', y2: '1' }, defs);
  mk('stop', { offset: '0%', 'stop-color': '#c9a86a' }, trim);
  mk('stop', { offset: '100%', 'stop-color': '#8a6a3a' }, trim);

  // PART 01 §4：旧版在这里画「框外暗侧＋接缝暖边」——因为影窗比 16:9 横，viewBox 按 meet 落位后左右各空一条带子，
  // 那条 7 单位的深色接缝在玩家眼里就是两道屏风：幕布看着还在往两边延伸，皮影却已经走不动了。
  // 现在演影档的视野按卡片比例撑开（stageView），看得见＝走得到，接缝与暗侧一起取消，整块卡片就是一张连续的幕布。
  // 灯底仍铺到 viewBox 之外（左右各 1400、上下各 800 用户单位）：视野撑到多宽都盖得住，不会露出卡片底色。
  bgLayer = mk('g', { id: 'layer-stagebg', display: 'none', 'pointer-events': 'none' }, null);
  const BG = { x: '-1400', y: '-800', width: '4720', height: '2680' };
  mk('rect', { ...BG, fill: 'url(#g-lamp)' }, bgLayer);
  bloomRect = mk('rect', { ...BG, fill: 'url(#g-bloom)' }, bgLayer);
  mk('rect', { ...BG, fill: 'url(#p-weave)', opacity: '0.5' }, bgLayer);
  mk('rect', { ...BG, fill: 'url(#g-vig)' }, bgLayer);
  svg.insertBefore(bgLayer, svg.querySelector('#layer-pieces') || svg.querySelector('#layer-rods'));   // 背景垫在皮件与杆层之下，不能夹在两组之间

  const panel = () => {
    const g = mk('g', {}, null);
    mk('rect', { x: '-40', y: '0', width: '1040', height: '1080', fill: 'url(#p-fold)' }, g);
    mk('path', { d: 'M-40 1046 Q 140 1100 320 1046 T 680 1046 T 1000 1046 L1000 1080 L-40 1080 Z', fill: 'url(#g-trim)' }, g);
    return g;
  };
  curtainLayer = mk('g', { id: 'layer-curtain', display: 'none', 'pointer-events': 'none', 'data-state': 'idle' });
  panelL = panel();
  curtainLayer.appendChild(panelL);
  panelR = panel();
  panelR.setAttribute('transform', 'translate(1920 0) scale(-1 1)');
  curtainLayer.appendChild(panelR);
  svg.appendChild(curtainLayer);                            // 盖在所有层之上

  subscribe(() => {
    const staged = state.mode === 'stage';
    bgLayer.setAttribute('display', staged ? '' : 'none');
    if (staged && !shimmerRaf && !reducedMotion()) shimmerRaf = requestAnimationFrame(shimmer);
    if (!staged) { stopShimmer(); if (!anim) setPanels(0); }
  });
  setPanels(0);
  // 建层可能晚于第一次模式切换（playCurtain 里才 build）：按当前模式立即同步一次
  const staged = state.mode === 'stage';
  bgLayer.setAttribute('display', staged ? '' : 'none');
  if (staged && !reducedMotion()) shimmerRaf = requestAnimationFrame(shimmer);
}

function stopShimmer() {
  if (shimmerRaf) cancelAnimationFrame(shimmerRaf);
  shimmerRaf = 0;
  if (bloomRect) bloomRect.setAttribute('opacity', '1');
}

// 光晕微闪：两条不可通约正弦叠加，幅度 ±3%，读杆不受扰
function shimmer(now) {
  shimmerRaf = state.mode === 'stage' && !reducedMotion() ? requestAnimationFrame(shimmer) : 0;
  const t = now / 1000;
  const o = 1 - 0.03 + 0.03 * (0.55 * Math.sin(t * 2 * Math.PI / 3.7) + 0.45 * Math.sin(t * 2 * Math.PI / 1.31 + 1.7));
  bloomRect.setAttribute('opacity', Math.max(0.8, Math.min(1, o)).toFixed(4));
}

const ease = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
const setPanels = c => {
  panelL.setAttribute('transform', `translate(${-1080 * c} 0)`);
  panelR.setAttribute('transform', `translate(${1920 + 1080 * c} 0) scale(-1 1)`);
};

export function curtainBusy() { return !!anim; }
export function curtainState() { return anim ? 'animating' : (cur >= 1 ? 'open' : 'closed'); }
export function curtainEvents() { return events.map(e => ({ ...e })); }

export function playCurtain(dir) {
  if (!curtainLayer) build();
  const to = dir === 'open' ? 1 : 0;
  if (reducedMotion()) {                            // 直切：无动画、无输入禁用窗口
    log(`start:${dir}`);
    cur = to; setPanels(cur);
    curtainLayer.setAttribute('display', 'none');
    curtainLayer.setAttribute('data-state', to ? 'open' : 'closed');
    log(`end:${dir}`);
    return;
  }
  const from = cur;
  if (from === to && !anim) {
    curtainLayer.setAttribute('display', 'none');
    return;
  }
  anim = { to, from, t0: performance.now(), dur: Math.max(120, DUR * Math.abs(to - from)) };
  svg.appendChild(curtainLayer);                    // 杆层可能后 append，幕布每次转场重新置顶
  curtainLayer.setAttribute('display', '');
  curtainLayer.setAttribute('data-state', dir === 'open' ? 'opening' : 'closing');
  svg.style.pointerEvents = 'none';                 // 转场窗口：真用户一律不响应
  log(`start:${dir}`);
  requestAnimationFrame(tickAnim);
}

function tickAnim(now) {
  const a = anim;
  if (!a) return;
  const p = Math.min(1, (now - a.t0) / a.dur);
  cur = a.from + (a.to - a.from) * ease(p);
  setPanels(cur);
  if (p < 1) { requestAnimationFrame(tickAnim); return; }
  anim = null;
  svg.style.pointerEvents = '';
  curtainLayer.setAttribute('data-state', a.to ? 'open' : 'closed');
  curtainLayer.setAttribute('display', 'none');    // 到位即隐：开=幕后无物，关=组装不挂幕
  log(`end:${a.to ? 'open' : 'close'}`);
}

// 探针/晨览兜底：允许外部在页面加载时就建层（不点登台也有背景可截图口径检查）
export function ensureCurtain() { if (!curtainLayer) build(); }
