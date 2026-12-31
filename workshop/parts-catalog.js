// 旧版资产目录供历史数据、工具和回归样例使用。造影台使用 BRAND_CATALOG。
import { bindRod, characterFromAssembly, controlIdOf, newCharacterId, ROD_KEYS } from './character.js';
import { BRAND_IP } from './brand-ip.js';
import { HUMAN_CATALOG, HUMAN_ROSTER } from './human-catalog.js';

export const PART_CATEGORIES = [
  { id: 'head', name: '头部' },
  { id: 'body', name: '身体' },
  { id: 'limb', name: '四肢' },
  { id: 'decor', name: '装饰' },
  { id: 'prop', name: '道具' },
];

export const CATALOG = [
  {
    id: 'ying-cone', name: '影·锥', category: 'body',
    w: 179.20, h: 194.83,
    src: 'assets/ying-cone.svg', fill: '#d9a441',
    anchors: [{ id: 'rivet-3', lx: 0.00, ly: -75.38 }, { id: 'rivet-4', lx: -19.20, ly: 20.62 }, { id: 'rivet-5', lx: 19.20, ly: 20.62 }, { id: 'rivet-6', lx: 0.00, ly: 87.82 }],
    home: { x: 564.28, y: 474.63 },
  },
  {
    id: 'ying-head', name: '影·首', category: 'head',
    w: 230.40, h: 236.80,
    src: 'assets/ying-head.svg', fill: '#d9a441',
    anchors: [{ id: 'rivet-3', lx: 0.00, ly: 108.80 }],
    home: { x: 564.28, y: 290.45 },
  },
  {
    id: 'ying-barL', name: '影·左横', category: 'limb',
    w: 212.27, h: 25.60,
    src: 'assets/ying-barL.svg', fill: '#c8862f',
    anchors: [{ id: 'rivet-4', lx: 87.26, ly: 0.00 }],
    home: { x: 457.82, y: 495.25 },
  },
  {
    id: 'ying-barR', name: '影·右横', category: 'limb',
    w: 231.62, h: 27.20,
    src: 'assets/ying-barR.svg', fill: '#c8862f',
    anchors: [{ id: 'rivet-5', lx: -96.85, ly: 0.80 }, { id: 'rivet-11', lx: 95.15, ly: -5.60 }],
    home: { x: 680.33, y: 494.45 },
  },
  {
    id: 'ying-dome', name: '影·穹', category: 'body',
    w: 224.00, h: 128.00,
    src: 'assets/ying-dome.svg', fill: '#6c7a34',
    anchors: [{ id: 'rivet-6', lx: 0.00, ly: -54.40 }, { id: 'rivet-7', lx: -76.80, ly: 38.40 }, { id: 'rivet-8', lx: 0.00, ly: 38.40 }, { id: 'rivet-9', lx: 70.40, ly: 38.40 }, { id: 'rivet-12', lx: 108.80, ly: 35.20 }],
    home: { x: 564.28, y: 616.85 },
  },
  {
    id: 'ying-f1', name: '影·撇一', category: 'limb',
    w: 45.70, h: 179.86,
    src: 'assets/ying-f1.svg', fill: '#c8862f',
    anchors: [{ id: 'rivet-7', lx: 8.51, ly: -72.46 }],
    home: { x: 478.97, y: 727.70 },
  },
  {
    id: 'ying-f2', name: '影·撇二', category: 'limb',
    w: 28.80, h: 191.58,
    src: 'assets/ying-f2.svg', fill: '#c8862f',
    anchors: [{ id: 'rivet-8', lx: 0.00, ly: -78.54 }, { id: 'rivet-10', lx: -6.40, ly: 86.26 }],
    home: { x: 564.28, y: 733.79 },
  },
  {
    id: 'ying-f3', name: '影·撇三', category: 'limb',
    w: 38.64, h: 173.55,
    src: 'assets/ying-f3.svg', fill: '#c8862f',
    anchors: [{ id: 'rivet-9', lx: -5.18, ly: -69.19 }],
    home: { x: 639.86, y: 724.44 },
  },
  {
    id: 'ying-tail', name: '影·尾钩', category: 'decor',
    w: 70.40, h: 67.20,
    src: 'assets/ying-tail.svg', fill: '#a83232',
    anchors: [{ id: 'rivet-10', lx: 0.00, ly: -20.80 }],
    home: { x: 557.88, y: 840.85 },
  },
  {
    id: 'ying-cres1', name: '影·彡一', category: 'decor',
    w: 133.38, h: 203.90,
    src: 'assets/ying-cres1.svg', fill: '#a83232',
    anchors: [{ id: 'rivet-11', lx: -46.14, ly: -68.40 }],
    home: { x: 821.62, y: 557.25 },
  },
  {
    id: 'ying-cres2', name: '影·彡二', category: 'decor',
    w: 118.94, h: 281.15,
    src: 'assets/ying-cres2.svg', fill: '#a83232',
    anchors: [{ id: 'rivet-12', lx: -46.69, ly: -115.33 }],
    home: { x: 719.77, y: 767.38 },
  },
  // —— 生旦新件（2026-11-20 二批）：ImageGen 皮影风位图，assets/part-*.png 已抠底裁边；
  // 锚点按成图目测标定（相对件中心），拼装时靠 12px 吸附互挂 ——
  {
    id: 'dan-head', name: '旦·头茬', category: 'head',
    w: 157, h: 230,
    src: 'assets/part-dan-head.png', fill: '#d9a441',
    anchors: [{ id: 'dan-neck', lx: -8, ly: 99 }],
  },
  {
    id: 'dan-robe', name: '旦·袍身', category: 'body',
    w: 185, h: 430,
    src: 'assets/part-dan-robe.png', fill: '#d9a441',
    anchors: [
      { id: 'dan-collar', lx: 0, ly: -202 },
      { id: 'dan-shoulder-l', lx: -52, ly: -160 },
      { id: 'dan-shoulder-r', lx: 52, ly: -160 },
    ],
  },
  {
    id: 'dan-armL', name: '旦·左臂', category: 'limb',
    w: 220, h: 210,
    src: 'assets/part-dan-armL.png', fill: '#c8862f',
    anchors: [{ id: 'dan-shoulder-l', lx: 95, ly: -44 }, { id: 'dan-hand-l', lx: -88, ly: -71 }],
  },
  {
    id: 'dan-armR', name: '旦·右臂', category: 'limb',
    w: 200, h: 210,
    src: 'assets/part-dan-armR.png', fill: '#c8862f',
    anchors: [{ id: 'dan-shoulder-r', lx: -90, ly: -44 }, { id: 'dan-hand-r', lx: 80, ly: -71 }],
  },
  {
    id: 'sheng-head', name: '生·头茬', category: 'head',
    w: 174, h: 230,
    src: 'assets/part-sheng-head.png', fill: '#d9a441',
    anchors: [{ id: 'sheng-neck', lx: 9, ly: 104 }],
  },
  {
    id: 'sheng-robe', name: '生·官袍', category: 'body',
    w: 179, h: 430,
    src: 'assets/part-sheng-robe.png', fill: '#d9a441',
    anchors: [
      { id: 'sheng-shoulder-l', lx: -57, ly: -86 },
      { id: 'sheng-shoulder-r', lx: 57, ly: -86 },
    ],
  },
  {
    id: 'prop-fan', name: '道具·折扇', category: 'prop',
    w: 240, h: 154,
    src: 'assets/part-fan.png', fill: '#a83232',
    anchors: [{ id: 'fan-pivot', lx: 0, ly: 70 }],
  },
];

// 原稿铆钉的父子挂法（data-a 为父、data-b 为子），store 初始化时直接建为 Mount
export const YING_MOUNTS = [
  { anchorId: 'rivet-3', parentId: 'ying-cone', childId: 'ying-head' },
  { anchorId: 'rivet-4', parentId: 'ying-cone', childId: 'ying-barL' },
  { anchorId: 'rivet-5', parentId: 'ying-cone', childId: 'ying-barR' },
  { anchorId: 'rivet-6', parentId: 'ying-cone', childId: 'ying-dome' },
  { anchorId: 'rivet-7', parentId: 'ying-dome', childId: 'ying-f1' },
  { anchorId: 'rivet-8', parentId: 'ying-dome', childId: 'ying-f2' },
  { anchorId: 'rivet-9', parentId: 'ying-dome', childId: 'ying-f3' },
  { anchorId: 'rivet-10', parentId: 'ying-f2', childId: 'ying-tail' },
  { anchorId: 'rivet-11', parentId: 'ying-barR', childId: 'ying-cres1' },
  { anchorId: 'rivet-12', parentId: 'ying-dome', childId: 'ying-cres2' }
];

const seq = new Map();

// #23 换头：零件「像头」= 身份标了头，或名字里带 头/首/茬（老档无 role 时靠名字兜底）
export const headLike = p => String(p.role || '').trim() === '头' || /(头|首|茬)/.test(String(p.name || ''));

export function entityFromCatalog(item, x, y) {
  const n = (seq.get(item.id) ?? 0) + 1;
  seq.set(item.id, n);
  return {
    id: `${item.id}-${n}`, name: `${item.name}·${n}`,
    x, y, w: item.w, h: item.h, rot: 0,
    src: item.src, fill: item.fill,
    anchors: item.anchors.map(a => ({ ...a })),
  };
}

// 按原稿位姿组装整套「影」字（id 不带序号，铆钉挂法直接可用）；生旦新件只入库、不进默认组装体
export function yingAssembly() {
  const yingParts = CATALOG.filter(p => p.id.startsWith('ying-'));
  const entities = yingParts.map(p => ({
    id: p.id, name: p.name,
    x: p.home.x, y: p.home.y, w: p.w, h: p.h, rot: 0,
    src: p.src, fill: p.fill,
    anchors: p.anchors.map(a => ({ ...a })),
  }));
  const mounts = YING_MOUNTS.map(m => ({
    parentId: m.parentId, childId: m.childId,
    parentAnchorId: m.anchorId, childAnchorId: m.anchorId,
  }));
  return { entities, mounts };
}

export const BRAND_PART_CATEGORIES = [
  { id: 'body', name: '身体' },
  { id: 'head', name: '头部' },
  { id: 'face', name: '五官' },
  { id: 'forelimb', name: '肢体' },
  { id: 'hindlimb', name: '腿足' },
  { id: 'wing', name: '翅膀' },
  { id: 'tail', name: '尾部' },
  { id: 'horn-ear', name: '角与耳朵' },
  { id: 'decor', name: '装饰' },
  { id: 'geometry', name: '基础几何' },
  { id: 'other', name: '其他部件' },
];

export function brandLibraryCategory(part) {
  if (part.id === 'hahayu-whisker') return 'face';
  if (part.id === 'shanshen-horn' || part.id.startsWith('dijiang-2-horn-')) return 'horn-ear';
  return BRAND_PART_CATEGORIES.some(group => group.id === part.category) ? part.category : 'other';
}

// 裁切范围、关节和操纵点均用 Illustrator 文档坐标（Y 朝上）。
// 两份帝江主体保留原稿中依赖正片叠底的足部和内层细节。
const BRAND_SCALE = 3.2;
const initialBrandParts = [
  { id: 'dijiang-1-body', name: '帝江 1 · 主体', category: 'body', rect: [11, -49, 213, -194], png: true,
    pivots: { 左翼: [122, -67], 右翼: [147, -73] } },
  { id: 'dijiang-1-wing-left', name: '帝江 1 · 左翼', category: 'wing', rect: [104, -9, 152, -77],
    pivots: { 翼根: [122, -67] } },
  { id: 'dijiang-1-wing-right', name: '帝江 1 · 右翼', category: 'wing', rect: [131, -36, 227, -88],
    pivots: { 翼根: [147, -73] } },
  { id: 'dijiang-2-body', name: '帝江 2 · 主体', category: 'body', rect: [28, -253, 183, -357], png: true,
    pivots: { 第一角: [58, -258], 第二角: [75, -261], 第三角: [111, -261], 第四角: [138, -270] } },
  { id: 'dijiang-2-horn-1', name: '帝江 2 · 第一角', category: 'decor', rect: [49, -228, 71, -262],
    pivots: { 角根: [58, -258] } },
  { id: 'dijiang-2-horn-2', name: '帝江 2 · 第二角', category: 'decor', rect: [66, -236, 89, -270],
    pivots: { 角根: [75, -261] } },
  { id: 'dijiang-2-horn-3', name: '帝江 2 · 第三角', category: 'decor', rect: [103, -223, 128, -267],
    pivots: { 角根: [111, -261] } },
  { id: 'dijiang-2-horn-4', name: '帝江 2 · 第四角', category: 'decor', rect: [130, -237, 162, -277],
    pivots: { 角根: [138, -270] } },
  { id: 'pendant-gold', name: '金色挂饰', category: 'prop', rect: [906, -661, 1049, -895], png: true,
    pivots: { 挂环: [979, -681] } },
  { id: 'pendant-olive', name: '橄榄色挂饰', category: 'prop', rect: [1098, -656, 1241, -893], png: true,
    pivots: { 挂环: [1170, -676] } },
  { id: 'chair-ochre', name: '赭色椅子', category: 'prop', rect: [922, -947, 1096, -1183], png: true,
    pivots: { 座面: [1015, -1080] } },
  { id: 'chair-teal', name: '青色椅子', category: 'prop', rect: [1111, -941, 1284, -1176], png: true,
    pivots: { 座面: [1205, -1075] } },
];

const initialBrandRoles = ['dijiang-1', 'dijiang-2'];
const brandParts = [
  ...initialBrandParts.map(part => ({
    ...part, character: initialBrandRoles.find(id => part.id.startsWith(`${id}-`)) ?? null,
  })),
  ...BRAND_IP.flatMap(({ id, name, layers }) => layers.map(part => ({
    ...part,
    id: `${id}-${part.key}`,
    name: `${name} · ${part.name}`,
    character: id,
    folder: 'ip/',
    pivots: part.key === 'body'
      ? Object.fromEntries(layers.filter(piece => piece.pivot).map(piece => [piece.name, piece.pivot]))
      : { 接点: part.pivot },
  }))),
];

const rectCenter = ([left, top, right, bottom]) => [(left + right) / 2, (top + bottom) / 2];
function brandLocal(rect, [x, y]) {
  const [cx, cy] = rectCenter(rect);
  return { lx: (x - cx) * BRAND_SCALE, ly: (cy - y) * BRAND_SCALE };
}

const brandCatalog = brandParts.map(({ id, name, character, category, rect, folder = '', png, pivots }) => ({
  id, name, character, category,
  w: (rect[2] - rect[0]) * BRAND_SCALE,
  h: (rect[1] - rect[3]) * BRAND_SCALE,
  src: `assets/brand/${folder}${id}.${png ? 'png' : 'svg'}`,
  anchors: Object.entries(pivots).map(([id, point]) => ({ id, ...brandLocal(rect, point) })),
}));

// 本阶段的创作入口展示角色件。上一阶段的道具文件随旧作品继续使用。
const reusableParts = {
  'dijiang-2-horn-1': 'dijiang-2-horn-4',
  'dijiang-2-horn-2': 'dijiang-2-horn-4',
  'dijiang-2-horn-3': 'dijiang-2-horn-4',
  'sanshoumin-sole-right': 'sanshoumin-sole-left',
  'pingpeng-leg-right': 'pingpeng-leg-left',
};
const reusableNames = {
  'dijiang-2-horn-4': '帝江 2 · 通用角',
  'sanshoumin-sole-left': '三首民 · 通用足片',
  'pingpeng-leg-left': '屏蓬 · 通用足片',
};
export const BRAND_CATALOG = brandCatalog
  .filter(part => part.character && !reusableParts[part.id])
  .map(part => reusableNames[part.id] ? { ...part, name: reusableNames[part.id] } : part);
const brandPartById = new Map(brandParts.map((part, i) => [part.id, { ...brandCatalog[i], rect: part.rect }]));

function brandEntity(item, id, name, x, y) {
  const { category, w, h, src, anchors } = item;
  return { id, name, category, x, y, w, h, rot: 0, src, anchors: anchors.map(a => ({ ...a })) };
}

export function entityFromBrandCatalog(item, x, y) {
  const n = (seq.get(item.id) ?? 0) + 1;
  seq.set(item.id, n);
  return brandEntity(item, `${item.id}-${newCharacterId()}`, `${item.name}·${n}`, x, y);
}

const brandPresets = [
  {
    id: 'dijiang-1', name: '帝江 1', origin: [119, -101.5],
    layers: ['wing-left', 'wing-right', 'body'],
    joints: [
      ['wing-left', '左翼', '翼根'],
      ['wing-right', '右翼', '翼根'],
    ],
    grips: [['body', [112, -115], '主体'], ['wing-left', [126, -30], '左翼外侧'], ['wing-right', [198, -57], '右翼外侧']],
  },
  {
    id: 'dijiang-2', name: '帝江 2', origin: [105.5, -290],
    layers: ['horn-1', 'horn-3', 'body', 'horn-4', 'horn-2'],
    joints: [
      ['horn-1', '第一角', '角根'], ['horn-2', '第二角', '角根'],
      ['horn-3', '第三角', '角根'], ['horn-4', '第四角', '角根'],
    ],
    grips: [['body', [106, -300], '主体'], ['horn-1', [62, -238], '第一角'], ['horn-4', [151, -247], '第四角']],
  },
  ...BRAND_IP.map(({ layers, ...preset }) => ({
    ...preset,
    layers: layers.map(part => part.key),
    joints: layers.filter(part => part.pivot).map(part => [part.key, part.name, '接点']),
  })),
];

export const BRAND_PRESETS = brandPresets.map(({ id, name }) => ({
  id, name, thumbnail: `assets/brand/previews/${id}.png`,
}));

// PART 06 §2：官方角色 ↔ 已设计完成的文创作品卡原图 的对应表。
//   实情（写进交付，不虚构）：用户并没有真的给到三足蟾／山魈／哈哈鱼这些文创成品的原图文件——
//   `06_cards/02_official_merch_reference.webp` 只是一条 29KB 的三联参考条（每格约 230px），离 1080×1440 成片口径差一个数量级。
//   按 §2「没有实际提供原图的角色不虚构官方作品卡」，这里只登记文件放进哪里才算数：card.js 逐个探文件，
//   读不到就整段落回 DIY 纹样卡，绝不裁参考条充数、绝不 AI 重绘。
export const OFFICIAL_MERCH = Object.fromEntries(BRAND_PRESETS.map(({ id, name }) => [id, { name, art: `assets/brand/merch/${id}.png` }]));

// 给 card.js 比对用的出厂结构（每套官方预设现生成一份，逐件比创作内容；见 §3）
export function officialPresetModels() {
  return BRAND_PRESETS.map(({ id, name }) => ({ id, name, model: createBrandPreset(id) })).filter(x => !!x.model);
}

// —— PART K §1：传统皮影 ——
// 这批生旦零件 2026-11-20 二批就进了仓库（上面 legacy CATALOG 里那六件），一直只以「散件」身份存在，
// 从没被编成能直接取用的影人。本节只做编排：一件素材都不新下载、不生成、不冒充。
// 位图的锚点本来就是像素口径，所以这里不再过 BRAND_SCALE。
const tradRoster = [
  {
    id: 'dan', name: '旦角', thumbnail: 'assets/part-dan-head.png',
    parts: [
      { id: 'dan-robe', name: '旦·袍身', category: 'body', w: 185, h: 430, src: 'assets/part-dan-robe.png', x: 960, y: 620,
        anchors: [{ id: 'dan-collar', lx: 0, ly: -202 }, { id: 'dan-shoulder-l', lx: -52, ly: -160 }, { id: 'dan-shoulder-r', lx: 52, ly: -160 }] },
      { id: 'dan-head', name: '旦·头茬', category: 'head', w: 157, h: 230, src: 'assets/part-dan-head.png', x: 968, y: 319,
        anchors: [{ id: 'dan-neck', lx: -8, ly: 99 }] },
      { id: 'dan-armL', name: '旦·左臂', category: 'limb', w: 220, h: 210, src: 'assets/part-dan-armL.png', x: 813, y: 504,
        anchors: [{ id: 'dan-shoulder-l', lx: 95, ly: -44 }, { id: 'dan-hand-l', lx: -88, ly: -71 }] },
      { id: 'dan-armR', name: '旦·右臂', category: 'limb', w: 200, h: 210, src: 'assets/part-dan-armR.png', x: 1102, y: 504,
        anchors: [{ id: 'dan-shoulder-r', lx: -90, ly: -44 }, { id: 'dan-hand-r', lx: 80, ly: -71 }] },
    ],
    // 头茬与两臂各挂袍身自己的铆钉；三根杆＝撑袍身 + 两只袖签（传统皮影就是这么拿的）
    links: [
      { childId: 'dan-head', parentId: 'dan-robe', parentAnchorId: 'dan-collar', childAnchorId: 'dan-neck' },
      { childId: 'dan-armL', parentId: 'dan-robe', parentAnchorId: 'dan-shoulder-l', childAnchorId: 'dan-shoulder-l' },
      { childId: 'dan-armR', parentId: 'dan-robe', parentAnchorId: 'dan-shoulder-r', childAnchorId: 'dan-shoulder-r' },
    ],
    grips: [
      { key: 'main', partId: 'dan-robe', lx: 0, ly: 120, label: '袍身' },
      { key: 'subA', partId: 'dan-armL', lx: -88, ly: -71, label: '左手袖' },
      { key: 'subB', partId: 'dan-armR', lx: 80, ly: -71, label: '右手袖' },
    ],
  },
  {
    id: 'sheng', name: '生角', thumbnail: 'assets/part-sheng-head.png',
    parts: [
      { id: 'sheng-robe', name: '生·官袍', category: 'body', w: 179, h: 430, src: 'assets/part-sheng-robe.png', x: 960, y: 620,
        anchors: [{ id: 'sheng-collar', lx: 0, ly: -202 }, { id: 'sheng-shoulder-l', lx: -57, ly: -86 }, { id: 'sheng-shoulder-r', lx: 57, ly: -86 }] },
      { id: 'sheng-head', name: '生·头茬', category: 'head', w: 174, h: 230, src: 'assets/part-sheng-head.png', x: 951, y: 314,
        anchors: [{ id: 'sheng-neck', lx: 9, ly: 104 }] },
      // 生角这批素材没有独立的手臂件，第三根杆落在既有的折扇上（书生执扇）：宁可换一件真存在的零件，
      // 也不把两根杆钉在同一件上凑数——一件一杆是 store.bindRodTo 的闸。
      { id: 'sheng-fan', name: '道具·折扇', category: 'prop', w: 240, h: 154, src: 'assets/part-fan.png', x: 1017, y: 464,
        anchors: [{ id: 'fan-pivot', lx: 0, ly: 70 }] },
    ],
    links: [
      { childId: 'sheng-head', parentId: 'sheng-robe', parentAnchorId: 'sheng-collar', childAnchorId: 'sheng-neck' },
      { childId: 'sheng-fan', parentId: 'sheng-robe', parentAnchorId: 'sheng-shoulder-r', childAnchorId: 'fan-pivot' },
    ],
    grips: [
      { key: 'main', partId: 'sheng-robe', lx: 0, ly: 120, label: '袍身' },
      { key: 'subA', partId: 'sheng-head', lx: 0, ly: -40, label: '头茬' },
      { key: 'subB', partId: 'sheng-fan', lx: 0, ly: -20, label: '扇面' },
    ],
  },
];

// PART 02 §3：「传统皮影」不再作为公开影人档出现——生角／旦角是通用行当散件，不是六款人形那种成品。
// 这里只是把入口摘掉：零件文件（assets/part-dan-*.png、part-sheng-*.png、part-fan.png）与
// tradRoster/createTradPreset 一字不动地留着，历史档案里那些用它们拼过的作品照样能读能改。
export const TRAD_PRESETS = [];
// 影人卡上的那句实话：生角没有手臂件，第三根杆走折扇，不宣称「双手袖签」。
export const TRAD_NOTE = { dan: '袍身＋头茬＋两臂：撑与两只袖签齐', sheng: '袍身＋头茬＋折扇：无独立手臂件' };
export const TRAD_CATALOG = tradRoster.flatMap(({ id, parts }) => parts.map(part => ({ ...part, character: 'legacy' })));

export function createTradPreset(id) {
  const preset = tradRoster.find(p => p.id === id);
  if (!preset) return null;
  const entities = preset.parts.map(({ id: partId, name, category, w, h, src, x, y, anchors }) => ({
    id: partId, name, category, x, y, w, h, rot: 0, src, anchors: anchors.map(a => ({ ...a })),
  }));
  const mounts = preset.links.map(link => ({ ...link }));
  const controls = preset.grips.map(({ partId, lx, ly, label }, i) => ({
    id: controlIdOf(partId, `g${i + 1}`), partId, from: 'custom', label, lx, ly,
  }));
  const model = characterFromAssembly(preset.name, entities, mounts, { rootId: preset.parts[0].id, controls });
  for (const { key, partId } of preset.grips) {
    const control = controls.find(c => c.partId === partId);
    bindRod(model, key, { partId, controlId: control.id });
  }
  return model;
}

// —— PART 02 §1/§2：人形皮影（六款重绘影人 ＋ 公共零件库 93 件）——
// 素材是用户 2026-12-15 给的 puppet_diy_parts 分件包：每款 15～18 件，头／冠／须／上臂／前臂／手掌／
// 大腿／小腿／鞋履／兵器都是能单独摘下来的零件，关节与三杆照包内 assembly.json 的 links/rods 换算。
// 建角色的路数与山海精怪、旧戏曲一字不差：通用角色数据结构＋通用操纵，没有任何一款有专属动画。
// 数据本体在 human-catalog.js（由 night/make-human-catalog.mjs 从包里翻译，不手改）。
export const HUMAN_PRESETS = HUMAN_ROSTER.map(({ id, name, thumbnail }) => ({ id, name, thumbnail }));
export const HUMAN_NOTE = Object.fromEntries(HUMAN_ROSTER.map(r => [r.id, r.note]));

// 零件库的合并分类：品牌原有那十类在前，人形包多出的几类补进对应位置，同名合并（头部／主体）。
export const LIBRARY_PART_CATEGORIES = [
  { id: 'body', name: '主体·服饰' },
  { id: 'head', name: '头部' },
  { id: 'face', name: '五官' },
  { id: 'headwear', name: '帽饰·发型' },
  { id: 'beard', name: '胡须' },
  { id: 'upperarm', name: '上臂' },
  { id: 'forearm', name: '前臂' },
  { id: 'hand', name: '手掌' },
  { id: 'forelimb', name: '肢体' },
  { id: 'thigh', name: '大腿' },
  { id: 'shin', name: '小腿' },
  { id: 'hindlimb', name: '腿足' },
  { id: 'shoe', name: '鞋履' },
  { id: 'wing', name: '翅膀' },
  { id: 'tail', name: '尾部' },
  { id: 'horn-ear', name: '角与耳朵' },
  { id: 'prop', name: '手持道具' },
  { id: 'decor', name: '装饰' },
  { id: 'geometry', name: '基础图形' },
  { id: 'other', name: '其他部件' },
];
const LIB_CATEGORY_IDS = new Set(LIBRARY_PART_CATEGORIES.map(c => c.id));
export function libraryCategory(part) {
  if (part.character === 'legacy' && part.category === 'limb') return 'forelimb';   // 旧戏曲那对「四肢」并进来
  return LIB_CATEGORY_IDS.has(part.category) ? part.category : 'other';
}

// 零件池＝三个来源合成的一张表：山海精怪 25 件＋人形皮影 93 件＋旧戏曲散件 6 件。
// 从库里点、往台上拖、换头都只认这一张表，所以跨来源混搭不需要任何特例。
export const LIBRARY_CATALOG = [...BRAND_CATALOG, ...HUMAN_CATALOG, ...TRAD_CATALOG];
export const libraryPartById = id => LIBRARY_CATALOG.find(p => p.id === id) || null;

export function createHumanPreset(id) {
  const preset = HUMAN_ROSTER.find(p => p.id === id);
  if (!preset) return null;
  const entities = preset.parts.map(({ id: partId, name, category, w, h, src, x, y, anchors }) => ({
    id: partId, name, category, x, y, w, h, rot: 0, src,
    anchors: anchors.map(({ id: anchorId, lx, ly, label }) => ({ id: anchorId, lx, ly, ...(label ? { label } : {}) })),
  }));
  const mounts = preset.links.map(({ movable, ...link }) => ({ ...link }));
  const controls = preset.grips.map(({ partId, anchorId, label, finger }, i) => {
    const anchor = entities.find(e => e.id === partId).anchors.find(a => a.id === anchorId);
    return {
      id: controlIdOf(partId, `g${i + 1}`), partId, from: 'custom',
      label: finger ? `${label}·${finger}` : label, lx: anchor.lx, ly: anchor.ly,
    };
  });
  const model = characterFromAssembly(preset.name, entities, mounts, { rootId: preset.rootId, controls });
  // 包里的 movable:false ＝这一件没有自己的手活（冠、须、兵器跟着本体走）。
  // characterFromAssembly 只认 rigid，所以按包原话把关节改成不可动，不额外编任何动作。
  const linkByChild = new Map(preset.links.map(l => [l.childId, l]));
  for (const joint of model.joints) {
    const link = linkByChild.get(joint.childId);
    if (link && link.movable === false) joint.movable = false;
  }
  for (const { key, partId } of preset.grips) {
    const control = controls.find(c => c.partId === partId);
    bindRod(model, key, { partId, controlId: control.id });
  }
  return model;
}


export function createBrandPreset(id) {
  const preset = brandPresets.find(p => p.id === id);
  if (!preset) return null;
  const partId = key => `${id}-${key}`;
  const [ox, oy] = preset.origin;
  const entities = preset.layers.map(key => {
    const part = brandPartById.get(partId(key));
    const [x, y] = rectCenter(part.rect);
    return brandEntity(part, part.id, part.name, 960 + (x - ox) * BRAND_SCALE, 540 + (oy - y) * BRAND_SCALE);
  });
  const rootId = partId('body');
  const mounts = preset.joints.map(([key, parentAnchorId, childAnchorId]) => ({
    parentId: rootId, childId: partId(key), parentAnchorId, childAnchorId,
  }));
  const controls = preset.grips.map(([key, point, label]) => {
    const part = brandPartById.get(partId(key));
    return { id: controlIdOf(part.id, 'grip'), partId: part.id, from: 'custom', label, ...brandLocal(part.rect, point) };
  });
  const model = characterFromAssembly(preset.name, entities, mounts, { rootId, controls });
  ROD_KEYS.forEach((key, i) => {
    const control = controls[i];
    bindRod(model, key, { partId: control.partId, controlId: control.id });
  });
  return model;
}
