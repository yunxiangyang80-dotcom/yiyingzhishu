// PART 04 §1：基础图形库。
// 十件代码绘制的原创几何件，全部走「一影知蜀」现有构成语言（正圆/圆弧/等宽条带＋透明叠色），
// 不引用任何外部素材、不冒充小组的正式精怪零件：它们进的是素材库里独立的一档，
// 名字与卡片都明写「基础图形」，和 assets/brand/** 那批正式资产分开。
//
// 坐标口径：每件的路径都画在 -50..50 这一格里（中心即原点），落到画布时按 w/100、h/100 缩放，
// 于是「改大小」不需要重算路径，铆钉也照件面四边取点，和上传件同一套公式。

export const SHAPE_BOX = 100;

// 星芒的顶点现算：8 个尖、内外两圈半径，省掉一长串手抄数字（手抄的错在图上看不出来）
function starPath(points = 8, outer = 48, inner = 19) {
  const step = Math.PI / points;
  const at = (r, a) => `${(Math.sin(a) * r).toFixed(2)},${(-Math.cos(a) * r).toFixed(2)}`;
  let d = '';
  for (let i = 0; i < points * 2; i++) d += `${i ? 'L' : 'M'}${at(i % 2 ? inner : outer, i * step)} `;
  return `${d}Z`;
}
// 整圆／椭圆（两段弧拼成，能带 fill-rule 做环与月牙）
const disc = (rx, ry, cx = 0) =>
  `M${cx - rx},0 a${rx},${ry} 0 1,0 ${2 * rx},0 a${rx},${ry} 0 1,0 ${-2 * rx},0 Z`;

export const SHAPES = [
  { id: 'circle', name: '圆形', box: [96, 96], d: disc(48, 48) },
  { id: 'ellipse', name: '椭圆形', box: [96, 58], d: disc(48, 29) },
  { id: 'half', name: '半圆', box: [92, 68], d: 'M-46,20 a46,46 0 0,1 92,0 Z' },
  { id: 'crescent', name: '月牙', box: [96, 96], rule: 'evenodd', d: `${disc(48, 48)} ${disc(40, 40, 19)}` },
  { id: 'drop', name: '水滴', box: [76, 94], d: 'M0,-46 C16,-22 38,-8 38,10 A38,38 0 1,1 -38,10 C-38,-8 -16,-22 0,-46 Z' },
  { id: 'fan', name: '扇形', box: [88, 76], d: 'M0,46 L-44,-14 A52,52 0 0,1 44,-14 Z' },
  { id: 'rrect', name: '圆角矩形', box: [92, 60], d: 'M-32,-30 h64 a14,14 0 0 1 14,14 v32 a14,14 0 0 1 -14,14 h-64 a14,14 0 0 1 -14,-14 v-32 a14,14 0 0 1 14,-14 Z' },
  { id: 'bar', name: '长条', box: [96, 18], d: 'M-39,-9 h78 a9,9 0 0 1 0,18 h-78 a9,9 0 0 1 0,-18 Z' },
  { id: 'ring', name: '圆环', box: [96, 96], rule: 'evenodd', d: `${disc(48, 48)} ${disc(30, 30)}` },
  { id: 'star', name: '星芒', box: [96, 96], d: starPath() },
];

export const SHAPE_BY_ID = new Map(SHAPES.map(s => [s.id, s]));

// §2 的色板：朱红／暖黄／青绿是一影知蜀的三根杆色，其余几枚取自现有皮影件的赭、橄榄、暖白、墨。
// 只给这一档件用，不动任何正式素材的原始配色。
export const SHAPE_PALETTE = [
  { id: 'red', name: '朱红', value: '#e2513b' },
  { id: 'yellow', name: '暖黄', value: '#f4c456' },
  { id: 'teal', name: '青绿', value: '#259c8a' },
  { id: 'ochre', name: '赭石', value: '#c8862f' },
  { id: 'olive', name: '橄榄', value: '#6c7a34' },
  { id: 'cream', name: '暖白', value: '#fffaf1' },
  { id: 'ink', name: '墨青', value: '#2c4a45' },
];
export const SHAPE_DEFAULT_FILL = '#e2513b';

// 件面默认尺寸：长边收到 150，短边按比例，免得一个圆点进来就糊住半张台
export const shapeDefaultSize = shape => {
  const k = 150 / Math.max(...shape.box);
  return { w: Math.round(shape.box[0] * k), h: Math.round(shape.box[1] * k) };
};

// 画布上的实体：带 shape 不带 src，渲染走 <path>，颜色/透明度存在件自己身上（随档保存）
export function entityFromShape(shape, x, y, { id, name, fill, opacity } = {}) {
  const { w, h } = shapeDefaultSize(shape);
  return {
    id: id || `shape-${shape.id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: name || shape.name,
    category: 'geometry', kind: 'custom',
    shape: shape.id, x, y, w, h, rot: 0,
    fill: fill || SHAPE_DEFAULT_FILL,
    opacity: Number.isFinite(opacity) ? opacity : 1,
    anchors: [
      { id: 'edge-n', lx: 0, ly: -h / 2 },
      { id: 'edge-s', lx: 0, ly: h / 2 },
      { id: 'edge-w', lx: -w / 2, ly: 0 },
      { id: 'edge-e', lx: w / 2, ly: 0 },
    ],
  };
}

// 素材库缩略图：同一份 d 直接画成一张独立 SVG，卡片和画布永远同一个形状，不存在两套画法走样
export function shapeThumb(shape, color = SHAPE_DEFAULT_FILL, size = 88) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-50 -50 100 100" width="${size}" height="${size}">`
    + `<path d="${shape.d}"${shape.rule ? ` fill-rule="${shape.rule}"` : ''} fill="${color}"/></svg>`;
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}

// 库里的条目（与正式角色件分列：卡片带 data-shape-id，不占 [data-part-id] 那个「25 件正式零件」的口径）
export const SHAPE_CATALOG = SHAPES.map(shape => {
  const { w, h } = shapeDefaultSize(shape);
  return {
    id: `shape-${shape.id}`, shapeId: shape.id, name: shape.name, category: 'geometry',
    w, h, src: null, thumb: shapeThumb(shape), anchors: [],
  };
});
