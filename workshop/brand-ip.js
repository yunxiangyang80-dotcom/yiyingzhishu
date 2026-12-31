// Illustrator 文档坐标（Y 朝上）。layers 由后向前排列，主体和保留的叠色组一起导出。
// pivot 是原稿接缝上的编辑建议位，源稿没有单独标注铆钉。
export const BRAND_IP = [
  {
    id: 'sanshoumin', name: '三首民', origin: [2156.5, -1568.5],
    layers: [
      { key: 'head', name: '三首', category: 'head', rect: [2119, -1421, 2239, -1495], pivot: [2165, -1493], png: true },
      { key: 'arm-left', name: '左臂', category: 'forelimb', rect: [2064, -1491, 2140, -1608], pivot: [2129, -1512], png: true },
      { key: 'body', name: '主体', category: 'body', rect: [2106, -1492, 2249, -1710], png: true },
      { key: 'sole-left', name: '左足片', category: 'hindlimb', rect: [2079, -1679, 2137, -1711], pivot: [2121, -1696] },
      { key: 'sole-right', name: '右足片', category: 'hindlimb', rect: [2171, -1692, 2231, -1716], pivot: [2209, -1700] },
    ],
    grips: [['body', [2174, -1599], '主体'], ['arm-left', [2081, -1586], '左臂末端'], ['head', [2170, -1437], '头部']],
  },
  {
    id: 'sanzuchan', name: '三足蟾', origin: [3061.5, -1571],
    layers: [
      { key: 'leg-back', name: '后足', category: 'hindlimb', rect: [2897, -1553, 3026, -1661], pivot: [3007, -1573], png: true },
      { key: 'body', name: '主体', category: 'body', rect: [2971, -1481, 3226, -1640], png: true },
      { key: 'leg-middle', name: '中足', category: 'hindlimb', rect: [3076, -1576, 3158, -1657], pivot: [3090, -1590], png: true },
    ],
    grips: [['body', [3102, -1556], '主体'], ['leg-back', [2935, -1636], '后足末端'], ['leg-middle', [3126.75, -1642.75], '中足末端']],
  },
  {
    id: 'shanshen', name: '山神', origin: [2122, -930],
    layers: [
      { key: 'plume', name: '喉羽', category: 'decor', rect: [2242, -836, 2272, -881], pivot: [2252, -839] },
      { key: 'horn', name: '额角', category: 'decor', rect: [2179, -774, 2208, -817], pivot: [2201, -810] },
      { key: 'body', name: '主体', category: 'body', rect: [1968, -791, 2275, -1086], png: true },
    ],
    grips: [['body', [2153, -932], '主体'], ['horn', [2185, -795], '额角外侧'], ['plume', [2267.5, -862.5], '喉羽外侧']],
  },
  {
    id: 'hahayu', name: '哈哈鱼', origin: [3062.5, -911.5],
    layers: [
      { key: 'whisker', name: '长须', category: 'decor', rect: [2979, -777, 3000, -833], pivot: [2988, -826] },
      { key: 'body', name: '主体', category: 'body', rect: [2952, -768, 3168, -1060], png: true },
      { key: 'fin', name: '背鳍', category: 'fin', rect: [3071, -849, 3166, -1010], pivot: [3102, -899], png: true },
    ],
    grips: [['body', [3071, -913], '主体'], ['whisker', [2987.75, -786.5], '长须外侧'], ['fin', [3153, -988], '背鳍外侧']],
  },
  {
    id: 'shanxiao', name: '山魈', origin: [2159, -2226.5],
    layers: [
      { key: 'body', name: '主体', category: 'body', rect: [2031, -2125, 2340, -2344], png: true },
      { key: 'mane-left', name: '后侧火鬃', category: 'decor', rect: [2045, -2152, 2122, -2260], pivot: [2097, -2216] },
      { key: 'mane-right', name: '前侧火鬃', category: 'decor', rect: [2117, -2141, 2213, -2259], pivot: [2178, -2220] },
      { key: 'crest', name: '火冠', category: 'decor', rect: [2120, -2109, 2209, -2169], pivot: [2203.5, -2164.25] },
      { key: 'tail', name: '尾部', category: 'tail', rect: [1978, -2176, 2050, -2204], pivot: [2046, -2197] },
    ],
    grips: [['body', [2170, -2226], '主体'], ['tail', [2003.5, -2192.5], '尾部外侧'], ['crest', [2163, -2136], '火冠外侧']],
  },
  {
    id: 'pingpeng', name: '屏蓬', origin: [2165, -2887],
    layers: [
      { key: 'body', name: '主体', category: 'body', rect: [2012, -2805, 2318, -2969], png: true },
      { key: 'leg-left', name: '左外足', category: 'hindlimb', rect: [2069, -2909, 2089, -2953], pivot: [2086.5, -2912.25] },
      { key: 'leg-right', name: '右内足', category: 'hindlimb', rect: [2172, -2924, 2191, -2968], pivot: [2188.25, -2927] },
    ],
    grips: [['body', [2164, -2878], '主体'], ['leg-left', [2076, -2942], '左外足末端'], ['leg-right', [2178, -2957], '右内足末端']],
  },
];
