// 皮影手台 2.0 · #28 手势映射提示
// 影窗里当场画出「哪只手、哪个指尖，此刻正压着哪一副的哪一根签」：
// 从掌心/指尖这一拍真正下发的点，连一条虚线到它控制的杆头或角色质心，旁边写清「撑 / 袖签·左 / 袖签·右 / 掌心平移」。
// 三条底线：
// 1) 单独一组 #layer-gesture，不碰 #layer-rods——存量探针「按 #layer-rods 数杆」的口径一字不动；
// 2) 全部节点 pointer-events:none——提示层绝不能挡住鼠标演皮影；
// 3) recorder.js 的 OVERLAY_LAYERS 里抹掉它——录制与导出 MP4 跟没有这一层时逐字节同路。
// 数据来源只有 gesture.bindings()（手势层自己算的只读快照），本文件不驱动物理。
import { bindings } from './gesture.js';

const NS = 'http://www.w3.org/2000/svg';
const HAND_COLORS = ['#e8b64c', '#7fc7c0'];        // 左手金 / 右手青：与深棕杆、绿把手都分得开
const INK = '#17140f';

let on = true;
let layer = null;

const el = (tag, attrs) => {
  const n = document.createElementNS(NS, tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  return n;
};

function syncBtn() {
  const b = document.getElementById('cam-hud-toggle');
  if (!b) return;
  b.textContent = on ? '提示' : '藏提示';
  b.title = on ? '影窗里画出每根手指正压着哪一根签：点一下收起来' : '把 finger→杆 的连线重新画回影窗';
  b.setAttribute('aria-pressed', String(on));
}

export function bindHudToggle(svg) {
  const b = document.getElementById('cam-hud-toggle');
  if (b) b.onclick = () => { on = !on; syncBtn(); render(svg); };
  syncBtn();
}
export const isHudOn = () => on;

function text(x, y, str, fill, attrs = {}) {
  const n = el('text', {
    x: String(x), y: String(y), fill, 'font-size': '26', 'font-weight': '600',
    'text-anchor': 'middle', 'paint-order': 'stroke', stroke: INK, 'stroke-width': '7',
    'stroke-linejoin': 'round', 'pointer-events': 'none',
    'data-gmap-text': '', ...attrs,
  });
  n.textContent = str;
  return n;
}

export function render(svgRoot) {
  const svg = svgRoot || document.getElementById('canvas');
  if (!svg) return;
  if (!layer || !layer.parentNode) {
    layer = svg.querySelector('#layer-gesture') || svg.appendChild(el('g', { id: 'layer-gesture' }));
  }
  const rows = on ? bindings() : [];
  const nodes = [];
  for (const b of rows) {
    const color = HAND_COLORS[b.hand % HAND_COLORS.length];
    // 这一副归谁：写在杆根质心上方，一眼看出「手放在哪副上方＝控哪副」
    if (b.items.length) {
      const c = b.items[0].to;
      nodes.push(text(c[0], c[1] - 120, `${b.handName} → ${b.actorName}`, color, { 'font-size': '30', 'data-gmap-owner': String(b.slot) }));
    }
    for (const it of b.items) {
      nodes.push(el('line', {
        x1: it.from[0], y1: it.from[1], x2: it.to[0], y2: it.to[1],
        stroke: color, 'stroke-width': 3, 'stroke-dasharray': '12 9', 'stroke-linecap': 'round',
        opacity: b.live && !b.pinned ? 0.9 : 0.4, 'pointer-events': 'none',
        'data-gmap-line': `${b.hand}:${it.kind}:${it.pieceId || 'body'}`,
      }));
      nodes.push(el('circle', {
        cx: it.from[0], cy: it.from[1], r: 12, fill: 'none', stroke: color, 'stroke-width': 3,
        'pointer-events': 'none', 'data-gmap-finger': `${b.hand}:${it.finger}`,
      }));
      nodes.push(text(it.to[0], it.to[1] - 22, it.label, color, { 'data-gmap-label': `${b.hand}:${it.finger}` }));
      nodes.push(text(it.from[0], it.from[1] + 40, it.finger, '#d8cdb8', { 'font-size': '22' }));
    }
  }
  layer.replaceChildren(...nodes);
}
