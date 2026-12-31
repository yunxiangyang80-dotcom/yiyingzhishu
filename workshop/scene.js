// PART K §2–§7：布景道具系统。
// 铁律（与任务书逐条对齐）：
//   ① 布景不是角色零件——一律不进 state.entities/mounts，不占登台名额，不绑手势，不参与三杆；
//   ② 叠放顺序＝幕布及基础背景 → 后景道具 → 皮影角色 → 前景道具，靠 SVG 文档序实现，不复制角色也不造虚拟操纵角色；
//   ③ 编辑选框画在独立的 #layer-scene-edit 上，recorder.js 把它列进清除名单，正式表演/录制/导出都不出现；
//   ④ 道具本体（#layer-scene-back / #layer-scene-front）不在清除名单里，所以录制、回放、导出都带着它走。
// 「一影知蜀」原创道具与代码绘制的基础布景在数据（kind）和界面上都分组，绝不混成同一类资产。
import { state, dispatch, subscribe, sceneItemsOf, sceneSnapshot, SCENE_LAYERS } from './store.js';

const NS = 'http://www.w3.org/2000/svg';
const P = {
  teal: '#55A595', tealDeep: '#2C665A', olive: '#6C7A34', ochre: '#B4762E',
  wood: '#8A5A2B', red: '#D03824', redDeep: '#9E2C1D', yellow: '#F0BE4B',
  cream: '#FFF9EF',
};

const mk = (tag, attrs = {}) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
};
const round = n => +n.toFixed(1);
const petals = (cx, cy, r, n, color, o) => Array.from({ length: n }, (_, i) => {
  const a = -Math.PI / 2 + i * 2 * Math.PI / n;
  return { t: 'circle', cx: round(cx + Math.cos(a) * r), cy: round(cy + Math.sin(a) * r), r, fill: color, 'fill-opacity': o };
});
const row = (x0, x1, step, make) => { const out = []; for (let x = x0; x <= x1 + 0.01; x += step) out.push(make(round(x))); return out; };

// —— 代码绘制的基础布景（任务书 §4）：少量高复用剪影形，自身中心为原点，靠 fill-opacity 互相叠色 ——
export const BASIC_PROPS = [
  {
    id: 'b-flower', name: '小花', group: '植物', w: 96, h: 150, home: 'ground', parts: [
      { t: 'path', d: 'M0 74 C -7 40 7 16 0 -12', stroke: P.tealDeep, 'stroke-width': 7, fill: 'none', 'stroke-linecap': 'round' },
      { t: 'ellipse', cx: -20, cy: 40, rx: 18, ry: 8, fill: P.teal, 'fill-opacity': .82, transform: 'rotate(-26 -20 40)' },
      { t: 'ellipse', cx: 20, cy: 54, rx: 16, ry: 7, fill: P.teal, 'fill-opacity': .7, transform: 'rotate(22 20 54)' },
      ...petals(0, -36, 17, 5, P.red, .78),
      { t: 'circle', cx: 0, cy: -36, r: 10, fill: P.yellow, 'fill-opacity': .95 },
    ],
  },
  {
    id: 'b-tuft', name: '草丛', group: '植物', w: 156, h: 104, home: 'ground', parts: [
      ...[-2, -1, 0, 1, 2].map(i => ({
        t: 'path',
        d: `M${i * 26 - 7} 50 Q ${i * 26 - 4} ${6 - Math.abs(i) * 8} ${i * 30 + 10} ${-42 + Math.abs(i) * 12} Q ${i * 26 + 6} ${4 - Math.abs(i) * 6} ${i * 26 + 7} 50 Z`,
        fill: i % 2 ? P.teal : P.tealDeep, 'fill-opacity': i % 2 ? .8 : .62,
      })),
    ],
  },
  {
    id: 'b-reed', name: '芦苇', group: '植物', w: 150, h: 250, home: 'ground', parts: [
      ...[-1, 0, 1].map(i => ({ t: 'path', d: `M${i * 30} 120 C ${i * 30 + 6} 40 ${i * 34 - 4} -30 ${i * 36} -92`, stroke: P.olive, 'stroke-width': 5, fill: 'none', 'stroke-linecap': 'round' })),
      ...[-1, 0, 1].map(i => ({ t: 'ellipse', cx: i * 36, cy: -104, rx: 11, ry: 26, fill: P.yellow, 'fill-opacity': .78 })),
      ...[-1, 1].map(i => ({ t: 'path', d: `M${i * 30} 60 Q ${i * 58} 26 ${i * 66} -6 Q ${i * 44} 24 ${i * 26} 46 Z`, fill: P.olive, 'fill-opacity': .6 })),
    ],
  },
  {
    id: 'b-tree', name: '大树', group: '植物', w: 280, h: 340, home: 'ground', parts: [
      { t: 'path', d: 'M-16 168 C -10 96 -22 40 -12 -18 L 14 -18 C 22 44 12 98 18 168 Z', fill: P.wood, 'fill-opacity': .9 },
      { t: 'path', d: 'M-12 30 C -46 6 -70 -18 -84 -52', stroke: P.wood, 'stroke-width': 9, fill: 'none', 'stroke-linecap': 'round' },
      { t: 'path', d: 'M14 14 C 52 -10 74 -30 92 -66', stroke: P.wood, 'stroke-width': 9, fill: 'none', 'stroke-linecap': 'round' },
      { t: 'circle', cx: -66, cy: -92, r: 62, fill: P.teal, 'fill-opacity': .58 },
      { t: 'circle', cx: 62, cy: -104, r: 66, fill: P.olive, 'fill-opacity': .55 },
      { t: 'circle', cx: -4, cy: -128, r: 78, fill: P.tealDeep, 'fill-opacity': .52 },
      { t: 'circle', cx: 18, cy: -70, r: 12, fill: P.cream, 'fill-opacity': .5 },
      { t: 'circle', cx: -40, cy: -118, r: 9, fill: P.cream, 'fill-opacity': .45 },
      { t: 'circle', cx: 52, cy: -140, r: 10, fill: P.cream, 'fill-opacity': .4 },
    ],
  },
  {
    id: 'b-branch', name: '树枝', group: '植物', w: 240, h: 140, home: 'hang', parts: [
      { t: 'path', d: 'M-116 46 C -50 18 24 -6 116 -44', stroke: P.wood, 'stroke-width': 10, fill: 'none', 'stroke-linecap': 'round' },
      { t: 'path', d: 'M-34 26 C -22 -4 -18 -22 -20 -46', stroke: P.wood, 'stroke-width': 6, fill: 'none', 'stroke-linecap': 'round' },
      { t: 'path', d: 'M40 4 C 56 -18 62 -34 62 -56', stroke: P.wood, 'stroke-width': 6, fill: 'none', 'stroke-linecap': 'round' },
      ...[[-56, 6], [-20, -52], [8, -14], [62, -62], [96, -34]].map(([cx, cy], i) => ({
        t: 'ellipse', cx, cy, rx: 20, ry: 9, fill: i % 2 ? P.teal : P.olive, 'fill-opacity': .74,
        transform: `rotate(${-34 + i * 16} ${cx} ${cy})`,
      })),
    ],
  },
  {
    id: 'b-cloud', name: '云朵', group: '自然景物', w: 250, h: 116, home: 'sky', parts: [
      ...[[-64, 6, 34], [-16, -14, 44], [36, 0, 32], [72, 12, 24]].map(([cx, cy, r], i) => ({
        t: 'circle', cx, cy, r, fill: P.cream, 'fill-opacity': .72 - i * .04,
      })),
      { t: 'rect', x: -92, y: 8, width: 184, height: 34, rx: 17, fill: P.cream, 'fill-opacity': .66 },
      { t: 'circle', cx: 104, cy: -26, r: 18, fill: P.yellow, 'fill-opacity': .34 },
    ],
  },
  {
    id: 'b-hill', name: '山丘', group: '自然景物', w: 480, h: 190, home: 'ground', parts: [
      { t: 'path', d: 'M-240 92 C -170 -14 -96 -46 -30 20 C 10 60 40 84 60 92 Z', fill: P.olive, 'fill-opacity': .5 },
      { t: 'path', d: 'M-40 92 C 30 -30 120 -58 240 74 L 240 92 Z', fill: P.tealDeep, 'fill-opacity': .58 },
      { t: 'path', d: 'M96 40 C 118 12 146 6 172 26', stroke: P.cream, 'stroke-width': 6, fill: 'none', 'stroke-opacity': .4 },
    ],
  },
  {
    id: 'b-sun', name: '太阳', group: '自然景物', w: 180, h: 180, home: 'sky', parts: [
      ...Array.from({ length: 8 }, (_, i) => ({
        t: 'rect', x: -4, y: -86, width: 8, height: 26, rx: 4, fill: P.yellow, 'fill-opacity': .8,
        transform: `rotate(${i * 45} 0 0)`,
      })),
      { t: 'circle', cx: 0, cy: 0, r: 52, fill: P.yellow, 'fill-opacity': .88 },
      { t: 'circle', cx: 0, cy: 0, r: 34, fill: P.red, 'fill-opacity': .3 },
    ],
  },
  {
    id: 'b-moon', name: '月亮', group: '自然景物', w: 150, h: 150, home: 'sky', parts: [
      { t: 'path', d: 'M18 -66 A 66 66 0 1 0 18 66 A 52 52 0 1 1 18 -66 Z', fill: P.yellow, 'fill-opacity': .9 },
      { t: 'circle', cx: -26, cy: -18, r: 8, fill: P.ochre, 'fill-opacity': .3 },
      { t: 'circle', cx: -34, cy: 22, r: 6, fill: P.ochre, 'fill-opacity': .26 },
    ],
  },
  {
    id: 'b-bridge', name: '小桥', group: '场景道具', w: 360, h: 160, home: 'ground', parts: [
      { t: 'path', d: 'M-176 62 C -120 -34 120 -34 176 62 L 176 78 C 120 -14 -120 -14 -176 78 Z', fill: P.wood, 'fill-opacity': .86 },
      { t: 'path', d: 'M-150 40 C -100 -20 100 -20 150 40', stroke: P.ochre, 'stroke-width': 8, fill: 'none', 'stroke-opacity': .7 },
      ...row(-140, 140, 56, x => ({ t: 'rect', x: x - 5, y: -14, width: 10, height: 44, rx: 5, fill: P.wood, 'fill-opacity': .74 })),
    ],
  },
  {
    id: 'b-fence', name: '栏杆', group: '场景道具', w: 360, h: 130, home: 'ground', parts: [
      { t: 'rect', x: -176, y: -44, width: 352, height: 14, rx: 7, fill: P.ochre, 'fill-opacity': .84 },
      { t: 'rect', x: -176, y: 16, width: 352, height: 11, rx: 6, fill: P.ochre, 'fill-opacity': .7 },
      ...row(-160, 160, 40, x => ({ t: 'rect', x: x - 6, y: -40, width: 12, height: 92, rx: 6, fill: P.wood, 'fill-opacity': .78 })),
    ],
  },
  {
    id: 'b-window', name: '窗框', group: '场景道具', w: 210, h: 240, home: 'ground', parts: [
      { t: 'rect', x: -100, y: -116, width: 200, height: 232, rx: 16, fill: P.redDeep, 'fill-opacity': .78 },
      { t: 'rect', x: -80, y: -96, width: 160, height: 192, rx: 10, fill: P.cream, 'fill-opacity': .62 },
      { t: 'rect', x: -6, y: -96, width: 12, height: 192, fill: P.redDeep, 'fill-opacity': .8 },
      { t: 'rect', x: -80, y: -6, width: 160, height: 12, fill: P.redDeep, 'fill-opacity': .8 },
      ...[[-44, -52], [44, -52], [-44, 44], [44, 44]].map(([cx, cy]) => ({ t: 'circle', cx, cy, r: 12, fill: P.yellow, 'fill-opacity': .5 })),
    ],
  },
  {
    id: 'b-pavilion', name: '亭台', group: '场景道具', w: 300, h: 280, home: 'ground', parts: [
      { t: 'path', d: 'M-146 -44 C -96 -104 -44 -136 0 -136 C 44 -136 96 -104 146 -44 L 116 -34 C 70 -84 26 -104 0 -104 C -26 -104 -70 -84 -116 -34 Z', fill: P.redDeep, 'fill-opacity': .82 },
      { t: 'rect', x: -12, y: -152, width: 24, height: 26, rx: 8, fill: P.yellow, 'fill-opacity': .8 },
      { t: 'rect', x: -104, y: -36, width: 16, height: 148, rx: 8, fill: P.wood, 'fill-opacity': .8 },
      { t: 'rect', x: 88, y: -36, width: 16, height: 148, rx: 8, fill: P.wood, 'fill-opacity': .8 },
      { t: 'rect', x: -128, y: 112, width: 256, height: 16, rx: 8, fill: P.ochre, 'fill-opacity': .8 },
      { t: 'rect', x: -150, y: 128, width: 300, height: 14, rx: 7, fill: P.ochre, 'fill-opacity': .6 },
      { t: 'rect', x: -60, y: -20, width: 120, height: 96, rx: 10, fill: P.yellow, 'fill-opacity': .26 },
    ],
  },
  // 任务书 §3 要的「黄色灯笼」本地没有对应正式资产（见 HANDOFF 缺失清单）；这一只是代码画的简形，
  // 命名和分组都不冒充团队原创道具。
  {
    id: 'b-lantern', name: '灯笼（简形）', group: '场景道具', w: 140, h: 220, home: 'hang', parts: [
      { t: 'rect', x: -5, y: -110, width: 10, height: 34, fill: P.wood, 'fill-opacity': .8 },
      { t: 'rect', x: -34, y: -80, width: 68, height: 14, rx: 7, fill: P.redDeep, 'fill-opacity': .86 },
      { t: 'ellipse', cx: 0, cy: -6, rx: 52, ry: 62, fill: P.yellow, 'fill-opacity': .82 },
      ...[-26, 0, 26].map(cx => ({ t: 'path', d: `M${cx} -64 C ${cx + 16} -6 ${cx + 16} 6 ${cx} 52`, stroke: P.ochre, 'stroke-width': 4, fill: 'none', 'stroke-opacity': .5 })),
      { t: 'rect', x: -30, y: 52, width: 60, height: 13, rx: 6, fill: P.redDeep, 'fill-opacity': .86 },
      { t: 'path', d: 'M0 66 L 0 104', stroke: P.red, 'stroke-width': 6, 'stroke-linecap': 'round' },
    ],
  },
];
const basicById = new Map(BASIC_PROPS.map(p => [p.id, p]));

// —— 「一影知蜀」原创道具：直接引用仓库里已有的素材文件（不重复导入、不改形状比例色彩）——
// w/h 取自 parts-catalog 里那份裁切框（AI 单位 × BRAND_SCALE 3.2），s0 只是首次摆上台的大小，比例原样保留。
export const BRAND_PROPS = [
  { def: 'chair-teal', name: '青色椅子', src: 'assets/brand/chair-teal.png', w: 553.6, h: 752, s0: .44, home: 'ground' },
  { def: 'chair-ochre', name: '赭色椅子', src: 'assets/brand/chair-ochre.png', w: 556.8, h: 755.2, s0: .44, home: 'ground' },
  { def: 'pendant-gold', name: '金色挂饰', src: 'assets/brand/pendant-gold.png', w: 457.6, h: 748.8, s0: .5, home: 'hang' },
  { def: 'pendant-olive', name: '橄榄色挂饰', src: 'assets/brand/pendant-olive.png', w: 457.6, h: 758.4, s0: .5, home: 'hang' },
  { def: 'prop-fan', name: '道具·折扇', src: 'assets/part-fan.png', w: 240, h: 154, s0: 1, home: 'hand' },
].map(p => ({ ...p, id: `p-${p.def}`, group: '原创' }));
const brandByDef = new Map(BRAND_PROPS.map(p => [p.def, p]));

export const SCENE_GROUPS = [
  { id: 'brand', name: '一影知蜀原创道具', items: BRAND_PROPS },
  { id: 'basic', name: '基础布景（代码绘制简形）', items: BASIC_PROPS.map(p => ({ ...p, group: p.group })) },
];
const groupOf = it => it.kind === 'brand' ? '原创道具' : `基础·${basicById.get(it.def)?.group || '布景'}`;

// —— 幕布样式：画在 #layer-backdrop，垫在幕布灯光底之下、后景道具之上，一律半透明叠色，不把灯影洗掉 ——
export const BACKDROPS = [
  { id: 'plain', name: '素幕', note: '只有原来的灯底，不加任何颜色' },
  { id: 'dusk', name: '暮色', note: '整幅压一层暖褐，像开演到后半本' },
  { id: 'moon', name: '月色', note: '青灰渐底加几粒星和一钩月' },
  { id: 'bamboo', name: '竹影', note: '斜几竿竹，戏台侧影' },
];

const BG = { x: -1400, y: -800, width: 4720, height: 2680 };
function paintBackdrop(host, id, ox = 960, oy = 497) {
  if (id === 'dusk') {
    host.appendChild(mk('rect', { ...BG, fill: '#7a4a1e', 'fill-opacity': '.18' }));
    host.appendChild(mk('rect', { x: BG.x, y: BG.y, width: BG.width, height: 900, fill: '#3b2a52', 'fill-opacity': '.12' }));
  } else if (id === 'moon') {
    host.appendChild(mk('rect', { ...BG, fill: '#2f4b63', 'fill-opacity': '.16' }));
    for (const [x, y, r] of [[-520, -260, 5], [-300, -420, 4], [-120, -300, 6], [240, -460, 4], [520, -280, 5], [760, -420, 4], [1180, -320, 5], [1420, -470, 4]]) {
      host.appendChild(mk('circle', { cx: ox + x, cy: oy + y, r, fill: P.cream, 'fill-opacity': '.7' }));
    }
    host.appendChild(mk('circle', { cx: ox + 460, cy: oy - 307, r: 58, fill: P.yellow, 'fill-opacity': '.5' }));
  } else if (id === 'bamboo') {
    for (const [x, o] of [[-760, .2], [-640, .14], [700, .18], [820, .12], [1180, .16]]) {
      host.appendChild(mk('rect', { x: ox + x, y: BG.y, width: 26, height: BG.height, fill: P.tealDeep, 'fill-opacity': o, transform: `rotate(6 ${ox + x} ${oy + 43})` }));
      for (const y of [-820, -440, -60, 320]) host.appendChild(mk('rect', { x: ox + x - 6, y: oy + y, width: 38, height: 9, fill: P.tealDeep, 'fill-opacity': Math.min(.3, o + .06), transform: `rotate(6 ${ox + x} ${oy + 43})` }));
    }
    for (const [cx, cy] of [[-700, -300], [-600, -180], [760, -340], [880, -200], [1240, -260]]) {
      host.appendChild(mk('ellipse', { cx: ox + cx, cy: oy + cy, rx: 46, ry: 15, fill: P.tealDeep, 'fill-opacity': '.16', transform: `rotate(-26 ${ox + cx} ${oy + cy})` }));
    }
  }
}

let svgRoot = null, backdropLayer = null, backLayer = null, frontLayer = null, editLayer = null;
let built = false;

function ensureOrder() {
  const pieces = document.getElementById('layer-pieces');
  if (!svgRoot || !pieces) return;
  const stagebg = document.getElementById('layer-stagebg');
  // 任务书 §5 的叠放序：幕布及基础背景 → 后景道具 → 皮影角色 → 前景道具。
  // 侧幕那圈阴影（#layer-stagebg，导出时会被剥掉）压在底色之上、布景之前；每次渲染都重订锚点，
  // 谁后建层（curtain.js 是在登台时才 build）都不会把顺序顶乱。
  if (stagebg && stagebg.nextElementSibling !== backLayer) svgRoot.insertBefore(stagebg, backLayer);
  if (backdropLayer.nextElementSibling !== backLayer) svgRoot.insertBefore(backdropLayer, backLayer);
  if (backLayer.nextElementSibling !== pieces) svgRoot.insertBefore(backLayer, pieces);
  if (pieces.nextElementSibling !== frontLayer) svgRoot.insertBefore(frontLayer, pieces.nextElementSibling);
  if (editLayer !== svgRoot.lastElementChild) svgRoot.appendChild(editLayer);   // 选框只给人看：它在录制清除名单里，压在最上层也不进成片
}

function buildLayers() {
  if (built) return;
  svgRoot = document.getElementById('canvas');
  const pieces = document.getElementById('layer-pieces');
  if (!svgRoot || !pieces) return;
  backdropLayer = mk('g', { id: 'layer-backdrop', 'data-scene-role': 'backdrop' });
  backLayer = mk('g', { id: 'layer-scene-back', 'data-scene-role': 'back' });
  frontLayer = mk('g', { id: 'layer-scene-front', 'data-scene-role': 'front' });
  editLayer = mk('g', { id: 'layer-scene-edit', 'data-scene-role': 'edit' });
  svgRoot.insertBefore(backdropLayer, pieces);
  svgRoot.insertBefore(backLayer, pieces);
  pieces.after(frontLayer);
  svgRoot.appendChild(editLayer);
  built = true;
  ensureOrder();
}

const visible = () => state.mode === 'stage';

function propNode(it) {
  const g = mk('g', {
    'data-scene-item': it.id, 'data-scene-def': it.def, 'data-scene-kind': it.kind, 'data-scene-layer': it.layer,
    transform: `translate(${round(it.x)} ${round(it.y)}) rotate(${round(it.rot)}) scale(${it.s})`,
  });
  const basic = basicById.get(it.def);
  if (basic) {
    for (const spec of basic.parts) { const { t, ...attrs } = spec; g.appendChild(mk(t, attrs)); }
  } else {
    const def = brandByDef.get(it.def);
    if (def) g.appendChild(mk('image', { href: def.src, x: -it.w / 2, y: -it.h / 2, width: it.w, height: it.h, preserveAspectRatio: 'none' }));
  }
  return g;
}

function editNode(it) {
  const g = mk('g', {
    'data-scene-hit': it.id, class: 'scene-edit' + (state.scene.sel === it.id ? ' on' : ''),
    transform: `translate(${round(it.x)} ${round(it.y)}) rotate(${round(it.rot)})`,
  });
  const w = it.w * it.s, h = it.h * it.s;
  g.appendChild(mk('rect', { x: -w / 2, y: -h / 2, width: w, height: h, rx: 10, class: 'scene-box' }));
  const tag = mk('text', { x: -w / 2, y: -h / 2 - 12, class: 'scene-tag' });
  tag.textContent = it.name;
  g.appendChild(tag);
  return g;
}

let lastSig = '';
export function renderScene(force) {
  buildLayers();
  if (!built) return;
  const on = visible();
  const sig = `${on}|${state.scene.backdrop}|${state.scene.editing}|${state.scene.sel}|`
    + state.scene.items.map(it => `${it.id}:${it.layer}:${round(it.x)},${round(it.y)}:${it.s}:${round(it.rot)}`).join(';');
  if (!force && sig === lastSig) return;
  lastSig = sig;
  const staged = state.mode === 'stage';
  ensureOrder();
  for (const layer of [backdropLayer, backLayer, frontLayer]) layer.setAttribute('display', on ? '' : 'none');
  if (!on) { backdropLayer.replaceChildren(); backLayer.replaceChildren(); frontLayer.replaceChildren(); editLayer.replaceChildren(); return; }
  backdropLayer.replaceChildren();
  paintBackdrop(backdropLayer, state.scene.backdrop);
  backLayer.replaceChildren(...sceneItemsOf('back').map(propNode));
  frontLayer.replaceChildren(...sceneItemsOf('front').map(propNode));
  editLayer.setAttribute('display', staged && state.scene.editing ? '' : 'none');
  editLayer.replaceChildren(...(state.scene.editing ? state.scene.items.map(editNode) : []));
}

export function initScene() {
  buildLayers();
  subscribe(() => renderScene());      // 场景态改动与 setMode 都走 listeners，签名一致时不重建 DOM
  renderScene(true);
}

// —— 台面上命中一件布景（events.js 在 stage 分支里调）——
export function sceneHitAt(clientX, clientY) {
  if (!built || !state.scene.editing) return null;
  const svg = document.getElementById('canvas');
  if (!svg) return null;
  const pt = svg.createSVGPoint();
  pt.x = clientX; pt.y = clientY;
  const ctm = svg.getScreenCTM();
  if (!ctm) return null;
  const p = pt.matrixTransform(ctm.inverse());
  let best = null;
  for (const it of state.scene.items) {
    const w = it.w * it.s, h = it.h * it.s;
    const a = -it.rot * Math.PI / 180;
    const dx = p.x - it.x, dy = p.y - it.y;
    const lx = dx * Math.cos(a) - dy * Math.sin(a);
    const ly = dx * Math.sin(a) + dy * Math.cos(a);
    if (Math.abs(lx) <= w / 2 && Math.abs(ly) <= h / 2) best = it;   // 后摆的盖住先摆的，取最后一个命中
  }
  return best;
}

export function moveSceneItem(id, x, y) {
  dispatch({ type: 'sceneSet', id, patch: { x: Math.round(x), y: Math.round(y) } });
}

// —— 面板 ——
let panelRefs = null;
let tab = 'curtain';
export function sceneTab() { return tab; }

function renderCurtainTab(host) {
  host.replaceChildren();
  // PART 04 §5a：这一档原来第一枚是「拉一次幕」＋一段原理说明。用户要演影台只留真正用得上的动作，
  // 拉幕整块下屏（连 .scene-pull 的样式、data-scene-pull 的处理和 curtain.js 的 sceneChange 一起摘干净）。
  // 幕布的合/开仍然在登台与回组装时照常走 curtain.js 的 playCurtain，不是把机制删了，只是不再当成一个手动按钮。
  const cap = document.createElement('p');
  cap.className = 'scene-cap';
  cap.textContent = '幕布底色';
  host.appendChild(cap);
  const grid = document.createElement('div');
  grid.className = 'scene-grid scene-grid-4';
  for (const b of BACKDROPS) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'scene-card' + (state.scene.backdrop === b.id ? ' on' : '');
    card.dataset.sceneBackdrop = b.id;
    card.title = b.note;
    const sw = mk('svg', { viewBox: '0 0 1920 1080', class: 'scene-thumb', preserveAspectRatio: 'none' });
    sw.appendChild(mk('rect', { x: 0, y: 0, width: 1920, height: 1080, fill: '#f2e2c4' }));
    sw.appendChild(mk('ellipse', { cx: 960, cy: 497, rx: 620, ry: 380, fill: '#fff6e2' }));
    paintBackdrop(sw, b.id);
    card.append(sw, Object.assign(document.createElement('span'), { textContent: b.name }));
    grid.appendChild(card);
  }
  host.appendChild(grid);
}

function propCard(item, kind) {
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'scene-card' + (kind === 'basic' ? ' is-basic' : ' is-brand');
  card.dataset.sceneAdd = item.def || item.id;   // addSceneProp 认的是 def（原创道具的 id 带 p- 前缀，查不到料）
  card.dataset.sceneKind = kind;
  card.title = kind === 'brand'
    ? `摆上团队原创道具「${item.name}」（默认后景，摆好后可改前景）`
    : `摆上基础布景「${item.name}」——代码绘制的简形，不是团队正式原创资产`;
  const svg = mk('svg', { viewBox: `${-item.w / 2} ${-item.h / 2} ${item.w} ${item.h}`, class: 'scene-thumb' });
  if (kind === 'brand') svg.appendChild(mk('image', { href: item.src, x: -item.w / 2, y: -item.h / 2, width: item.w, height: item.h, preserveAspectRatio: 'none' }));
  else for (const spec of item.parts) { const { t, ...attrs } = spec; svg.appendChild(mk(t, attrs)); }
  card.append(svg, Object.assign(document.createElement('span'), { textContent: item.name }));
  return card;
}

function renderPropsTab(host) {
  host.replaceChildren();
  const note = document.createElement('p');
  note.className = 'scene-note';
  note.textContent = '布景不是影人：不占登台名额、不绑手势、不参与三杆；皮影走动时布景留在原地。';
  host.appendChild(note);
  for (const group of SCENE_GROUPS) {
    const cap = document.createElement('p');
    cap.className = 'scene-cap';
    cap.textContent = group.name;
    host.appendChild(cap);
    const grid = document.createElement('div');
    grid.className = 'scene-grid';
    for (const item of group.items) grid.appendChild(propCard(item, group.id));
    host.appendChild(grid);
  }

  const cap = document.createElement('p');
  cap.className = 'scene-cap scene-cap-list';
  cap.textContent = `已摆上台 · ${state.scene.items.length} 件`;
  host.appendChild(cap);
  const list = document.createElement('div');
  list.className = 'scene-items';
  if (!state.scene.items.length) {
    const empty = document.createElement('p');
    empty.className = 'scene-empty';
    empty.textContent = '上面点一下就摆一件：台上可以直接拖动它，选中后能缩放、旋转、换前后景。';
    list.appendChild(empty);
  }
  state.scene.items.forEach((it, i) => {
    const rowEl = document.createElement('div');
    rowEl.className = 'scene-item' + (state.scene.sel === it.id ? ' on' : '');
    rowEl.dataset.sceneSel = it.id;
    const name = document.createElement('b');
    name.textContent = `${i + 1} ${it.name}`;
    const meta = document.createElement('span');
    meta.className = 'scene-kind';
    meta.textContent = groupOf(it);
    const ops = document.createElement('span');
    ops.className = 'scene-ops';
    const make = (attr, val, text, title) => {
      const el = document.createElement('button');
      el.type = 'button'; el.className = 'scene-op'; el.textContent = text; el.title = title;
      el.dataset[attr] = val;
      el.dataset.sceneId = it.id;
      return el;
    };
    ops.append(
      make('sceneLayer', it.id, it.layer === 'back' ? '改前景' : '改后景', '前景会遮住皮影，后景被皮影遮住'),
      make('sceneOrder', '1', '↑', '同层里往前挪'), make('sceneOrder', '-1', '↓', '同层里往后挪'),
      make('sceneScale', '1.12', '＋', '放大一档'), make('sceneScale', '0.89', '－', '缩小一档'),
      make('sceneRotate', '-6', '↺', '左转 6°'), make('sceneRotate', '6', '↻', '右转 6°'),
      make('sceneDup', it.id, '复制', '再摆一件同样的'), make('sceneDel', it.id, '请下台', '把这一件撤掉'),
    );
    rowEl.append(name, meta, ops);
    list.appendChild(rowEl);
  });
  host.appendChild(list);
}

export function renderScenePanel() {
  buildLayers();
  if (!panelRefs) {
    panelRefs = {
      tabs: document.getElementById('scene-tabs'),
      curtain: document.getElementById('scene-body-curtain'),
      props: document.getElementById('scene-body-props'),
    };
  }
  const { curtain, props } = panelRefs;
  if (!curtain || !props) return;
  curtain.hidden = tab !== 'curtain';
  props.hidden = tab !== 'props';
  if (panelRefs.tabs) for (const el of panelRefs.tabs.querySelectorAll('[data-scene-tab]')) {
    const on = el.dataset.sceneTab === tab;
    el.classList.toggle('on', on);
    el.setAttribute('aria-pressed', String(on));
  }
  if (tab === 'curtain') renderCurtainTab(curtain);
  else renderPropsTab(props);
}

export function setSceneTab(next) {
  tab = next === 'props' ? 'props' : 'curtain';
  renderScenePanel();
}

// 面板开合＝布景编辑态开合：关上的一刻选框消失，皮影与布景都留在台上继续演（§6）
export function setSceneEditing(on) {
  if (state.scene.editing === !!on) return;
  dispatch({ type: 'sceneEdit', on: !!on });
  renderScene();
}

export function bindScenePanel(root) {
  if (!root) return;
  root.addEventListener('click', ev => {
    const tabBtn = ev.target.closest('[data-scene-tab]');
    if (tabBtn) { setSceneTab(tabBtn.dataset.sceneTab); return; }
    const bd = ev.target.closest('[data-scene-backdrop]');
    if (bd) {
      dispatch({ type: 'sceneBackdrop', id: bd.dataset.sceneBackdrop });
      renderScene();
      if (state.scene.editing) renderScenePanel();
      return;
    }
    const add = ev.target.closest('[data-scene-add]');
    if (add) { addSceneProp(add.dataset.sceneAdd); return; }
    const act = ev.target.closest('[data-scene-del],[data-scene-dup],[data-scene-layer],[data-scene-order],[data-scene-scale],[data-scene-rotate]');
    if (act) {
      const id = act.dataset.sceneId || act.dataset.sceneDel || act.dataset.sceneDup || act.dataset.sceneLayer || state.scene.sel;
      if (act.dataset.sceneDel) dispatch({ type: 'sceneRemove', id });
      else if (act.dataset.sceneDup) dispatch({ type: 'sceneDuplicate', id });
      else if (act.dataset.sceneLayer) {
        const it = state.scene.items.find(x => x.id === id);
        if (it) dispatch({ type: 'sceneLayer', id, layer: it.layer === 'back' ? 'front' : 'back' });
      } else if (act.dataset.sceneOrder) {
        dispatch({ type: 'sceneSelect', id });
        dispatch({ type: 'sceneOrder', id, step: Number(act.dataset.sceneOrder) });
      } else if (act.dataset.sceneScale) {
        const it = state.scene.items.find(x => x.id === id);
        if (it) dispatch({ type: 'sceneSet', id, patch: { s: +Math.min(3, Math.max(.2, it.s * Number(act.dataset.sceneScale))).toFixed(3) } });
      } else if (act.dataset.sceneRotate) {
        const it = state.scene.items.find(x => x.id === id);
        if (it) dispatch({ type: 'sceneSet', id, patch: { rot: Math.round(it.rot + Number(act.dataset.sceneRotate)) } });
      }
      if (id) dispatch({ type: 'sceneSelect', id });
      renderScene();
      renderScenePanel();
      return;
    }
    const sel = ev.target.closest('[data-scene-sel]');
    if (sel) {
      dispatch({ type: 'sceneSelect', id: sel.dataset.sceneSel });
      renderScene();
      renderScenePanel();
    }
  });
}

let placed = 0;
export function addSceneProp(defId, at) {
  const basic = basicById.get(defId);
  const brand = brandByDef.get(defId);
  const def = basic || brand;
  if (!def) return null;
  const { w: CW, h: CH } = state.canvas;
  const home = def.home || 'ground';
  const y = at?.y ?? (home === 'sky' ? CH * .2 : home === 'hang' ? CH * .3 : CH * .74);
  // 落点在台心两侧错开，不叠在同一处
  const offs = [-.34, .34, -.16, .16, -.26, .26];
  const x = at?.x ?? Math.round(CW * .5 + offs[placed++ % offs.length] * CW);
  const ok = dispatch({
    type: 'sceneAdd',
    item: {
      def: defId, name: def.name, w: def.w, h: def.h, x: Math.round(x), y: Math.round(y),
      s: brand ? brand.s0 : 1, rot: 0, layer: 'back', kind: basic ? 'basic' : 'brand',
    },
  });
  if (!ok) return null;
  renderScene();
  if (tab === 'props') renderScenePanel();
  return state.scene.items.at(-1);
}

// —— 录制 / 回放 / 导出 / 存档（§7）——
export const snapshotScene = () => sceneSnapshot();

export function applyScene(data) {
  if (!data) return false;                 // 旧档没有布景这一格：原样打开，不拿现在的台面冒充那一场
  const ok = dispatch({ type: 'sceneLoad', scene: data });
  renderScene(true);
  return ok;
}

// 给探针/取证用：把某件布景挪到皮影身上，验证前后景谁遮谁
export const sceneItemById = id => state.scene.items.find(it => it.id === id) || null;
