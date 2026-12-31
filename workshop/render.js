// 核心渲染器：每次状态变化都清空图层、按数据全量重建，不做增量 DOM 修补
import { state, getEntity, jointsView, controlsOfEntity, controlLabel, anchorFaceName, EDIT_MODES, assemblyIssues, canMount, isCustomAnchor } from './store.js';
import { BRAND_CATALOG, BRAND_PART_CATEGORIES, LIBRARY_CATALOG, LIBRARY_PART_CATEGORIES, brandLibraryCategory, headLike, libraryCategory } from './parts-catalog.js';
import { SHAPE_BOX, SHAPE_BY_ID, SHAPE_CATALOG, SHAPE_DEFAULT_FILL, SHAPE_PALETTE } from './shapes.js';
import { listMaterials, getMaterialData, materialSizeText } from './materials.js';
import { ROD_KEYS, ROD_SLOTS } from './character.js';
import * as archive from './archive.js';
import { anchorWorld, getEntityBBox, calculateStageRatio, rotatePoint } from './math-utils.js';
import { flowRot, isRodsEnabled, rodGeomAt, simTime } from './timeline.js';
import { usesStagePose, stagePoseMap, liveRodGeom, stagedActors, isStageActive, designRodGeom } from './physics.js';
import { depthMap, scaleOf, blurOf, opacityOf, slotOf, setDepthLayout, setIdSlotTable } from './depth.js';
import { renderLampFX } from './lamp.js';
import { render as renderHud } from './hud.js';
import { draw as drawProjectedRods, holdsRod } from './xregion.js';

const NS = 'http://www.w3.org/2000/svg';
// §10 让位判据：只有演影操作台里、这根杆此刻正被手攥着、跨区域层确实在画那根直杆时才撤暗杆——
// 组装台与鼠标演皮影一律照旧，探针按 #layer-rods line 数杆的口径不受影响。
const xregionHolds = g => document.body.classList.contains('deck-on') && holdsRod(g.pieceId, g.side);
const el = (tag, attrs = {}) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
};

function clear(layer) {
  layer.replaceChildren();
}

// —— 离幕距离包装层（depth.js 的渲染侧消费者）——
// 全部 z=0 时 depthMap 返回 null，本段一个节点都不加：画面与现状逐像素一致、零开销。
// z>0 时按 slot 建一组「绕角色包围盒中心的缩放 + 模糊 + 变淡」包装组，
// 同角色的零件/铆钉/杆/选框都挂进对应组，整体像一幅被推远的皮影。
let svgRoot = null;
// PART 03 §2／§4：顶部那枚「高级／基础」开关删掉之后，「高级设置」这一块自己记住开合，默认展开。
// 以前它是模块级 false，面板每重画一次就把用户展开的那层收回去（切档、改一个数都会重画），这就是「跳回顶部、自动收起」的根。
let advancedOpen = true;

// PART 03 §5：删除「正在被挂接使用」的连接点要两次点击。这里只存那一次待确认（连零件一起记，换选别的件就作废），
// 6 秒不点自动收回，免得用户隔了十分钟回来随手一按就把一条关节拆了。
let armedAnchor = null;
let armedAnchorTimer = 0;
export function anchorDeleteArmed(partId, anchorId) { return !!armedAnchor && armedAnchor.partId === partId && armedAnchor.anchorId === anchorId; }
export function armAnchorDelete(partId, anchorId) {
  armedAnchor = { partId, anchorId };
  clearTimeout(armedAnchorTimer);
  armedAnchorTimer = setTimeout(() => { armedAnchor = null; renderAll(); }, 6000);
  renderAll();
}

// 编辑态的一句话反馈：绑上了/拦下了/为什么拦，写在编辑卡里，几秒后自己消失。
// 不弹窗、不占底栏高度——底栏那 62px 是硬约束，动它要出人命（探针按像素量）。
let editNote = null;
let editNoteTimer = 0;
export function setEditNote(text, ms = 5000) {
  editNote = text || null;
  clearTimeout(editNoteTimer);
  editNoteTimer = setTimeout(() => { editNote = null; renderAll(); }, ms);
  renderAll();
}
let depthFrames = null;                        // slot -> { z, s, cx, cy }；null = 全贴幕
const depthWraps = new Map();                  // `layerId/slot` -> 本帧包装组

function depthFilter(slot, std) {
  let defs = svgRoot.querySelector('defs#depth-defs');
  if (!defs) { defs = el('defs', { id: 'depth-defs' }); svgRoot.appendChild(defs); }
  let fo = defs.querySelector(`#depth-blur-${slot}`);
  if (!fo) {
    fo = el('filter', { id: `depth-blur-${slot}`, x: '-20%', y: '-20%', width: '140%', height: '140%' });
    fo.appendChild(el('feGaussianBlur'));
    defs.appendChild(fo);
  }
  fo.firstElementChild.setAttribute('stdDeviation', std.toFixed(2));
  return `url(#depth-blur-${slot})`;
}

function depthHost(layer, id) {
  if (!depthFrames) return layer;
  const slot = slotOf(id);
  const f = depthFrames.get(slot);
  if (!f) return layer;
  const key = `${layer.id}/${slot}`;
  let w = depthWraps.get(key);
  if (!w) {
    w = el('g', {
      transform: `translate(${f.cx} ${f.cy}) scale(${f.s}) translate(${-f.cx} ${-f.cy})`,
      opacity: opacityOf(f.z).toFixed(3),
      filter: depthFilter(slot, blurOf(f.z)),
      'data-depth-slot': String(slot),
    });
    layer.appendChild(w);
    depthWraps.set(key, w);
  }
  return w;
}

// —— 关节编辑（刚性融合）视图解析 ——
// mount.rigid 的零件不读自己的位姿：位置/角度 = 父件「正在被画的那一份」∘ rel（融合时刻记在父件静置系里）。
// flow=false：不含气口的合成（选框/铆钉/录制采样用，与挂载基线同一口径）；
// flow=true ：画面 transform 用——非刚性件在这里叠 flowRot，刚性件的气口已随父件一并转出，不再自己晃。
function viewResolver(baseViews) {
  const mountBy = new Map(state.mounts.map(m => [m.childId, m]));
  const memos = { base: new Map(), drawn: new Map() };
  const resolving = new Set();
  const raw = e => baseViews ? (baseViews.get(e.id) ?? e) : e;
  function resolve(e, flow) {
    const memo = memos[flow ? 'drawn' : 'base'];
    if (memo.has(e.id)) return memo.get(e.id);
    if (resolving.has(e.id)) return raw(e);
    resolving.add(e.id);
    const m = mountBy.get(e.id);
    let v;
    if (m && m.rigid && m.rel) {
      const p = getEntity(m.parentId);
      const pv = p ? resolve(p, flow) : raw(e);
      const [ox, oy] = rotatePoint(m.rel.lx, m.rel.ly, pv.rot);
      // #23 翻面：父件带 flip 时偏移的横向分量跟着镜像（rot 仍是物理系角，渲染层补 scale(-1 1)）
      v = pv.flip === -1
        ? { ...raw(e), x: pv.x - ox, y: pv.y + oy, rot: pv.rot + m.rel.lrot, rigid: true, flip: -1 }
        : { ...raw(e), x: pv.x + ox, y: pv.y + oy, rot: pv.rot + m.rel.lrot, rigid: true };
    } else {
      v = raw(e);
      if (flow) v = { ...v, rot: flowRot(v, v.rot) };
    }
    resolving.delete(e.id);
    memo.set(e.id, v);
    return v;
  }
  return resolve;
}

function renderPiece(group, entity, selected, view, drawn) {
  const v = view ?? entity;
  const d = drawn ?? v;
  const g = el('g', {
    // 气口层：keys/state 存的是手摆姿态，渲染角度在 viewResolver 里合成（刚性件随父件、非刚性件叠 flowRot）
    transform: d.flip === -1
      ? `translate(${d.x} ${d.y}) scale(-1 1) rotate(${d.rot})`   // #23 翻面：镜像画，角度仍用键帧里的物理系角
      : `translate(${d.x} ${d.y}) rotate(${d.rot})`,
    'data-entity-id': entity.id,
  });
  // PART 04 §1/§2：基础图形是「画」出来的件，不是贴图。颜色与透明度存在件自己身上，
  //   所以换色/改淡不需要重算路径；缩放交给这条 scale，路径始终是 -50..50 那一格。
  if (entity.shape) {
    const shape = SHAPE_BY_ID.get(entity.shape);
    if (shape) {
      g.appendChild(el('path', {
        d: shape.d,
        transform: `scale(${entity.w / SHAPE_BOX} ${entity.h / SHAPE_BOX})${entity.mirrored ? ' scale(-1 1)' : ''}`,
        fill: entity.fill || SHAPE_DEFAULT_FILL,
        'fill-opacity': Number.isFinite(entity.opacity) ? entity.opacity : 1,
        ...(shape.rule ? { 'fill-rule': shape.rule } : {}),
      }));
    }
  }
  if (entity.src) {
    const image = el('image', {
      href: entity.src,
      x: -entity.w / 2, y: -entity.h / 2, width: entity.w, height: entity.h,
      preserveAspectRatio: 'none',
    });
    if (entity.mirrored) image.setAttribute('transform', 'scale(-1 1)');
    g.appendChild(image);
  }
  g.appendChild(el('rect', {
    x: -entity.w / 2, y: -entity.h / 2, width: entity.w, height: entity.h,
    // 有真图时占位 rect 只保留可点击的透明命中区，不透明 fill 会盖住 <image>
    fill: entity.src || entity.shape ? 'transparent' : (entity.fill ?? 'none'),
    stroke: entity.src || entity.shape ? 'none' : '#b9a18c', 'stroke-width': 2, 'stroke-dasharray': entity.src ? '6 4' : 'none',
    rx: 4,
  }));
  if (!entity.src && !entity.shape) {
    const label = el('text', { x: 0, y: 6, 'text-anchor': 'middle', fill: '#4d4139', 'font-size': 18, 'font-weight': '700' });
    label.textContent = entity.name;
    g.appendChild(label);
  }
  group.appendChild(g);
  if (selected) {
    const selHost = depthHost(selLayer, entity.id);
    const b = getEntityBBox(v);
    const cx = (b.x0 + b.x1) / 2;
    selHost.appendChild(el('rect', {
      x: b.x0 - 6, y: b.y0 - 6, width: b.x1 - b.x0 + 12, height: b.y1 - b.y0 + 12,
      fill: 'none', stroke: '#e2513b', 'stroke-width': 2.5, 'stroke-dasharray': '10 6',
      rx: 6, 'pointer-events': 'none',
    }));
    // 直接操纵手柄：拖四角改大小（绕中心，关节点等比跟随），拖顶部圆点改旋转
    selHost.appendChild(el('line', {
      x1: cx, y1: b.y0, x2: cx, y2: b.y0 - 18,
      stroke: '#e2513b', 'stroke-width': 1.5, 'pointer-events': 'none', 'data-rot-stem': entity.id,
    }));
    selHost.appendChild(el('circle', {
      cx, cy: b.y0 - 28, r: 9,
      fill: '#259c8a', stroke: '#fffaf1', 'stroke-width': 2,
      'data-rot-grip': entity.id, style: 'cursor:grab',
    }));
    for (const corner of ['nw', 'ne', 'sw', 'se']) {
      const hx = corner.endsWith('w') ? b.x0 : b.x1;
      const hy = corner.startsWith('n') ? b.y0 : b.y1;
      selHost.appendChild(el('rect', {
        x: hx - 8, y: hy - 8, width: 16, height: 16,
        fill: '#f4c456', stroke: '#fffaf1', 'stroke-width': 1.5, rx: 2,
        'data-resize': entity.id, 'data-corner': corner,
        style: `cursor:${corner === 'nw' || corner === 'se' ? 'nwse' : 'nesw'}-resize`,
        title: '拖拽缩放；按住 Shift 原比例',
      }));
    }
  }
}

let pieceLayer, anchorLayer, selLayer, rodLayer, propsBody, propsEl, libList;
let editLayer = null;                          // 编辑态专用层：只在「设置关节 / 布置操纵杆」时存在，回拼装即整层摘掉

// 登台模式：每帧把「基态 pose ⊕ 物理偏移」合成成一份只读视图；物理偏移一行都不落 store
function stageViews() {
  if (!usesStagePose()) return null;
  const poses = stagePoseMap();
  const map = new Map();
  for (const e of state.entities) {
    const p = poses.get(e.id);
    map.set(e.id, p ? { ...e, x: p.x, y: p.y, rot: p.rot, ...(p.flip ? { flip: p.flip } : {}) } : e);
  }
  return map;
}

// 录制采样口：画面此刻真正显示的合成姿势（基态 ⊕ 全部物理贡献，不含气口）。
// 与 stageViews 同一处、同一份数据源：物理层以后加什么（fling、多点抓杆）都自动流进键帧，
// 录制侧不需要知道物理由哪几项组成。非登台（或回放态）返回 null，调用方回落到 store 原值。
export function composedPose() {
  const views = stageViews();
  if (!views) return null;
  const resolve = viewResolver(views);
  return {
    entities: state.entities.map(e => {
      const r = resolve(e, false);
      return r === e ? e : { ...e, x: r.x, y: r.y, rot: r.rot, ...(r.flip ? { flip: r.flip } : {}) };
    }),
    mounts: state.mounts,
  };
}

function renderRods(views) {
  if (!rodLayer) return;
  clear(rodLayer);
  const liveRods = views ? liveRodGeom() : [];
  // PART G §2：这一句留在 isRodsEnabled() 之前——关杆时也要把跨区域层擦干净、把 held 账目收回，
  // 彩线本身该不该画由 xregion.draw 自己按同一个开关决定（手势帧也走同一判据）。
  drawProjectedRods(liveRods);
  if (!isRodsEnabled()) return;
  if (state.mode !== 'stage' && assemblyIssues().cycles.length) return;
  if (views) {                                                   // 登台：实时杆几何（v1 rodWorld 的现场版）
    // 亮影窗上中棕杆没有对比度（v1 用深棕黑）；垫一层浅色描边，导出黑底视频里也看得见。
    // 描边用 polyline 且不带 data-rod：存量探针按 #layer-rods line / [data-rod] 数杆，口径不变。
    for (const g of liveRods) {
      // PART B §10：演影操作台里被手攥着的那三根，画的是跨区域层那一根连续直杆（同一件号同一条线）。
      // 这里再画一根暗杆就成了「旧暗杆 + 新彩杆」两套叠影，所以这一拍让位；鼠标操纵/藏杆线时照旧画满。
      if (xregionHolds(g)) continue;
      const host = depthHost(rodLayer, g.pieceId);
      host.appendChild(el('polyline', {
        points: `${g.x1},${g.y1} ${g.x2},${g.y2}`,
        fill: 'none', stroke: 'rgba(126,217,197,.62)', 'stroke-width': 7, 'stroke-linecap': 'round', 'pointer-events': 'none',
      }));
      host.appendChild(el('line', {
        x1: g.x1, y1: g.y1, x2: g.x2, y2: g.y2,
        stroke: '#55423a', 'stroke-width': 3.5, 'stroke-linecap': 'round', 'pointer-events': 'none',
        'data-rod': g.pieceId, 'data-rod-handle': '', 'data-rod-side': g.side,
      }));
      host.appendChild(el('circle', {
        cx: g.x2, cy: g.y2, r: 11,
        fill: '#259c8a', stroke: '#fffaf1', 'stroke-width': 2, 'pointer-events': 'none',
      }));
    }
    return;
  }
  const t = simTime();
  for (const e of state.entities) {
    const g = rodGeomAt(e, t);
    if (!g) continue;
    const host = depthHost(rodLayer, e.id);
    host.appendChild(el('line', {
      x1: g.x1, y1: g.y1, x2: g.x2, y2: g.y2,
      stroke: g.color || '#8a7668', 'stroke-width': 4, 'stroke-linecap': 'round', 'pointer-events': 'none',
      'data-rod': e.id, 'data-rod-key': g.rodKey || '', 'data-rod-side': g.side || '',
    }));
    host.appendChild(el('circle', {
      cx: g.x2, cy: g.y2, r: 9,
      fill: g.color || '#f4c456', stroke: '#fffaf1', 'stroke-width': 2, 'pointer-events': 'none',
    }));
  }
}

// #28 逐树成副之后，「这一件属于哪一副」的真值只在台上清单里（零件 id 不带 #N 尾缀，光看 id 猜不出）。
// 把它登记给离幕层，第二副的推拉/属性面板才走自己的槽；台下清空＝旧尾缀口径逐字不变。
function syncDepthSlots() {
  const m = new Map();
  if (isStageActive()) for (const a of stagedActors()) for (const id of a.pieceIds) m.set(id, a.slot - 1);
  setIdSlotTable(m);
}

// —— 造影台编辑层：关节标记 / 操纵点 / 杆位落点。拼装态与登台态一律不建这层，
//     所以「默认画面的 SVG 节点数」与改版前逐字相同，存量探针的计数口径不受影响。
function ensureEditLayer() {
  if (editLayer && svgRoot.contains(editLayer)) return editLayer;
  editLayer = el('g', { id: 'layer-edit' });
  svgRoot.insertBefore(editLayer, anchorLayer.nextSibling);
  return editLayer;
}

function dropEditLayer() {
  if (editLayer) { editLayer.remove(); editLayer = null; }
}

function renderEditLayer(viewOf) {
  const tool = state.connectionTool;
  if (state.mode === 'stage' || (state.editMode === 'parts' && !tool && !state.inspectBeforeStage)) {
    dropEditLayer(); return;
  }
  const host = ensureEditLayer();
  clear(host);

  if (state.inspectBeforeStage) {
    const issues = assemblyIssues();
    for (const id of new Set([...issues.disconnected, ...issues.invalid, ...issues.cycles])) {
      const part = getEntity(id);
      if (!part) continue;
      const b = getEntityBBox(viewOf(part));
      host.appendChild(el('rect', {
        x: b.x0 - 10, y: b.y0 - 10, width: b.x1 - b.x0 + 20, height: b.y1 - b.y0 + 20, rx: 8,
        class: 'assembly-issue', 'data-assembly-issue': id, 'pointer-events': 'none',
      }));
    }
  }

  if (tool) {
    const target = tool.kind !== 'connect' ? tool.partId : tool.parentPoint ? tool.childId : tool.parentId;
    for (const part of state.entities) {
      if (target ? part.id !== target : !canMount(state, part.id, tool.childId)) continue;
      for (const a of part.anchors) {
        const w = anchorWorld(viewOf(part), a);
        host.appendChild(el('circle', { cx: w.x, cy: w.y, r: 10, class: 'connection-target',
          'data-connection-part': part.id, 'data-connection-point': a.id }));
      }
    }
    if (tool.parentPoint) {
      const parent = getEntity(tool.parentId);
      const child = getEntity(tool.childId);
      if (parent && child) {
        const a = anchorWorld(viewOf(parent), tool.parentPoint);
        host.appendChild(el('circle', { cx: a.x, cy: a.y, r: 11, class: 'connection-picked', 'pointer-events': 'none' }));
        if (tool.childPoint) {
          const b = anchorWorld(viewOf(child), tool.childPoint);
          host.appendChild(el('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: 'connection-line' }));
          host.appendChild(el('circle', { cx: b.x, cy: b.y, r: 11, class: 'connection-picked', 'pointer-events': 'none' }));
        }
      }
    }
  }
  if (state.editMode === 'parts') return;
  if (state.editMode === 'joints') {
    for (const j of jointsView()) {
      const c = j.movable ? '#e2513b' : '#259c8a';
      const { pw, cw } = j;
      if (j.mount.free && Math.hypot(pw.x - cw.x, pw.y - cw.y) > 1) host.appendChild(el('line', {
        x1: pw.x, y1: pw.y, x2: cw.x, y2: cw.y, class: 'connection-line',
      }));
      const g = el('g', { transform: `translate(${j.x} ${j.y})`, 'data-joint-marker': j.childId, class: 'joint-marker' });
      g.appendChild(el('circle', {
        r: 13, fill: c, 'fill-opacity': .18, stroke: c, 'stroke-width': 2.5,
        'stroke-dasharray': j.movable ? '' : '4 3',
      }));
      g.appendChild(el('circle', {
        r: 4.5, fill: j.movable ? c : '#fffaf1', stroke: '#fffaf1', 'stroke-width': 1.5, 'pointer-events': 'none',
      }));
      host.appendChild(g);
    }
    if (!tool) {
      const part = getEntity(state.selectedId);
      for (const a of part?.anchors.filter(isCustomAnchor) ?? []) {
        const w = anchorWorld(viewOf(part), a);
        host.appendChild(el('circle', { cx: w.x, cy: w.y, r: 8, class: 'connection-target',
          'pointer-events': 'none' }));
      }
    }
    return;
  }

  // 布杆态：先画设计杆（与物理层同一个 buildPlan 选杆），再画可点的操纵点
  if (assemblyIssues().cycles.length) return;
  const { geoms } = designRodGeom();
  const boundByPiece = new Map(geoms.map(g => [g.pieceId, g]));
  for (const key of ROD_KEYS) {
    const b = state.rods[key];
    if (!b) continue;
    const g = boundByPiece.get(b.partId);
    if (!g || !g.control) continue;
    host.appendChild(el('line', {
      x1: g.x1, y1: g.y1, x2: g.x2, y2: g.y2, stroke: g.color || ROD_SLOTS[key].color,
      'stroke-width': 5, 'stroke-linecap': 'round', 'stroke-opacity': .85, 'pointer-events': 'none',
    }));
    host.appendChild(el('circle', {
      cx: g.x1, cy: g.y1, r: 9, fill: 'none', stroke: g.color || ROD_SLOTS[key].color, 'stroke-width': 3,
      'data-rod-root': key, class: 'rod-root',
    }));
  }
  // PART J §1：落杆的圈以前只画在「当前选中件」上，于是选好了副杆去点另一件——那一件上一个圈都没有，
  // 看着就是「点了没反应」。现在整副的落点都画出来：选中件那组最实，其余件淡一档，已占件的圈压成灰圈。
  const pool = state.entities.flatMap(e => controlsOfEntity(e.id));
  const boundCtl = new Map(ROD_KEYS.map(k => [state.rods[k]?.controlId, k]).filter(([, k]) => k));
  const busyPart = new Map(ROD_KEYS.map(k => [state.rods[k]?.partId, k]).filter(([, k]) => k));
  const curColor = ROD_SLOTS[state.rodSlot]?.color || '#e2513b';
  for (const c of pool) {
    const e = state.entities.find(x => x.id === c.partId);
    const w = anchorWorld(viewOf(e), { lx: c.lx, ly: c.ly });
    const slot = boundCtl.get(c.id);
    const busy = busyPart.get(c.partId);
    const taken = busy && busy !== slot;                       // 别的杆已经占了这一件（同件换点也算撞）
    const here = c.partId === state.selectedId;                // 选中件那组画得最实，其余淡一档
    host.appendChild(el('circle', {
      cx: w.x, cy: w.y, r: slot ? 9 : here ? 8 : 6.5,
      fill: slot ? ROD_SLOTS[slot].color : '#fffaf1',
      'fill-opacity': slot ? 1 : .92,
      stroke: slot ? '#fffaf1' : taken ? '#9a938a' : curColor,
      'stroke-width': slot ? 2 : here ? 2.5 : 2, 'stroke-dasharray': slot ? '' : '3 3',
      opacity: slot || here ? 1 : taken ? .38 : .62,
      'data-control': c.id, 'data-control-part': c.partId, 'data-control-bound': slot || '',
      'data-control-busy': busy || '', class: 'ctl-dot' + (taken ? ' busy' : ''),
    }));
  }
}

function renderPiecesAndRods(views) {
  const resolve = viewResolver(views);
  const viewOf = e => resolve(e, false);
  clear(pieceLayer); clear(anchorLayer); clear(selLayer);
  const drawn = new Map(state.entities.map(e => [e.id, resolve(e, true)]));

  // 离幕距离：全 0 时 depthMap 返回 null，下面一行包装都不做（与无此功能时逐字节同路）；
  // z>0 时按 slot 取「该角色全部零件绘制位姿并集包围盒」的中心为缩放原点，并登记画面框供命中反解。
  depthWraps.clear();
  depthFrames = null;
  syncDepthSlots();
  const zs = depthMap(state.entities.map(e => e.id));
  if (zs) {
    const boxes = new Map();
    for (const e of state.entities) {
      const s = slotOf(e.id);
      if (!zs.get(s)) continue;
      const b = getEntityBBox(drawn.get(e.id));
      const cur = boxes.get(s);
      boxes.set(s, cur
        ? { x0: Math.min(cur.x0, b.x0), y0: Math.min(cur.y0, b.y0), x1: Math.max(cur.x1, b.x1), y1: Math.max(cur.y1, b.y1) }
        : b);
    }
    depthFrames = new Map();
    const layout = [];
    const { w: CW, h: CH } = state.canvas;
    for (const [s, b] of boxes) {
      const z = zs.get(s);
      const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
      // 放大上限：以缩放原点为锚，四边都还在画布内才允许——「离幕最远仍整体在幕内」由这条兜住
      const fit = Math.min(
        b.x0 < cx ? cx / (cx - b.x0) : Infinity,
        b.x1 > cx ? (CW - cx) / (b.x1 - cx) : Infinity,
        b.y0 < cy ? cy / (cy - b.y0) : Infinity,
        b.y1 > cy ? (CH - cy) / (b.y1 - cy) : Infinity,
      );
      const sc = z > 0 ? Math.min(scaleOf(z), Math.max(1, fit)) : 1;
      depthFrames.set(s, { z, s: sc, cx, cy });
      layout.push([s, { cx, cy, s: sc, x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 }]);
    }
    setDepthLayout(layout);
  } else {
    setDepthLayout([]);
  }

  for (const e of state.entities) renderPiece(depthHost(pieceLayer, e.id), e, e.id === state.selectedId, viewOf(e), drawn.get(e.id));
  renderRods(views);
  renderLampFX(drawn);                                    // 灯影氛围：默认关=层都不建；开=同格时钟确定性相位（在零件之下、随 SVG 进导出）

  // 刚性融合的铆钉改固定样式（方块）：两侧关节都标出来，一眼看出这一处不再活动
  const fixed = new Set();
  for (const m of state.mounts) {
    if (!m.rigid) continue;
    fixed.add(`${m.childId}/${m.childAnchorId}`);
    fixed.add(`${m.parentId}/${m.parentAnchorId}`);
  }
  clear(anchorLayer);
  for (const e of state.entities) {
    const v = viewOf(e);
    const host = depthHost(anchorLayer, e.id);
    for (const a of e.anchors) {
      const w = anchorWorld(v, a);
      if (fixed.has(`${e.id}/${a.id}`)) {
        host.appendChild(el('rect', {
          x: w.x - 6, y: w.y - 6, width: 12, height: 12,
          fill: '#7ed9c5', stroke: '#fffaf1', 'stroke-width': 2, rx: 2,
          'data-anchor': `${e.id}/${a.id}`, 'data-rigid-joint': '', 'pointer-events': 'none',
        }));
      } else {
        host.appendChild(el('circle', {
          cx: w.x, cy: w.y, r: 7,
          fill: '#e2513b', stroke: '#fffaf1', 'stroke-width': 2,
          'data-anchor': `${e.id}/${a.id}`, 'pointer-events': 'none',
        }));
      }
    }
  }
  renderHud(svgRoot);                                    // #28 手势映射提示：没绑手时这一组是空的，等于不存在
  renderEditLayer(viewOf);                               // 造影台编辑层：拼装/登台两态直接摘掉整层
}

// 呼吸帧专用：只重画画面层，不碰属性面板/零件库——整块 DOM 每帧重建会让按钮点击永远凑不齐 down+up
export function renderFlowFrame() {
  renderPiecesAndRods(stageViews());
}

// —— 造影台属性面板：编辑态页签 + 关节卡 / 杆位卡（复用既有 .prop-card/.prop-row/.unmount-btn 皮肤）——
const propRow = (label, ...nodes) => {
  const r = document.createElement('div');
  r.className = 'prop-row';
  if (label) {
    const s = document.createElement('span');
    s.textContent = label;
    r.appendChild(s);
  }
  r.append(...nodes.filter(Boolean));
  return r;
};

const propSelect = (ds, value, opts, title) => {
  const sel = document.createElement('select');
  sel.className = 'role-select';
  sel.dataset[ds] = value;
  sel.title = title || '';
  for (const o of opts) {
    const op = document.createElement('option');
    op.value = o.value;
    op.textContent = o.label;
    sel.appendChild(op);
  }
  sel.value = String(value ?? '');
  return sel;
};

const propBtn = (ds, value, text, title, cls = 'unmount-btn joint-btn') => {
  const b = document.createElement('button');
  b.className = cls;
  b.dataset[ds] = value;
  b.textContent = text;
  b.title = title || '';
  return b;
};

const editValue = (ds, value, attrs = {}) => {
  const i = document.createElement('input');
  i.type = 'number';
  i.className = 'rot-input';
  i.value = String(value ?? '');
  Object.assign(i, attrs);
  i.dataset[ds] = value === null ? '' : String(value);
  return i;
};

function editModeBar() {
  const bar = document.createElement('div');
  bar.className = 'edit-tabs';
  bar.dataset.editTabs = '';
  // PART 03 §2：「选择主体」这一枚删了——它做的事就是把左栏切到「主体」档，而左栏本来就有一枚同名入口，
  // 右侧属性栏里再放一枚等于同一动作两处入口、还挤掉一格让三档换行。设为主体仍在「高级设置」里。
  for (const key of ['parts', 'joints', 'rods']) {
    const m = EDIT_MODES[key];
    const b = document.createElement('button');
    b.className = 'edit-tab' + (state.editMode === key ? ' on' : '');
    b.dataset.editMode = key;
    b.textContent = m.name;
    b.title = m.hint;
    bar.appendChild(b);
  }
  return bar;
}

// 一件上几颗铆钉的方位名可能撞车（两颗都算「下连接点」）：撞了就补序号，绝不把 rivet-11 这类内部编号顶回屏上
function anchorNames(e) {
  const m = new Map();
  for (const a of e?.anchors || []) m.set(a.id, anchorFaceName(e.id, a.id));
  const seen = new Map();
  for (const [id, n] of m) seen.set(n, [...(seen.get(n) || []), id]);
  for (const [n, ids] of seen) if (ids.length > 1) ids.forEach((id, i) => m.set(id, `${n}${i + 1}`));
  return m;
}
const anchorLabel = (e, anchorId) => anchorId == null ? '件心'
  : (anchorNames(e).get(anchorId) ?? anchorFaceName(e.id, anchorId));
const partName = id => getEntity(id)?.name ?? id ?? '未知零件';

function connectionControls(sel) {
  const group = document.createElement('div');
  const tool = state.connectionTool;
  const add = propBtn('addAnchor', sel.id, '添加连接点', '在当前零件上的任意位置添加连接点');
  const start = propBtn('connectStart', sel.id, '在画布连接', '以当前零件为子件，分别点选父件和子件上的连接位置');
  start.disabled = sel.id === state.rootId || !state.entities.some(e => canMount(state, e.id, sel.id));
  const header = document.createElement('p');
  header.className = 'prop-note';
  header.textContent = '连接点用于挂载。可动关节绕子件接点转动。操纵点在「布置操纵杆」设置。';
  group.append(header, propRow('', add, start));
  if (tool) {
    const prompt = document.createElement('p');
    prompt.className = 'edit-note';
    prompt.textContent = tool.kind === 'add' ? '在当前零件上点选新连接位置。'
      : tool.kind === 'move' ? '在当前零件上点选连接点的新位置。'
      : !tool.parentPoint ? '先在父件上点连接位置。也可先从下方选择父件。'
      : !tool.childPoint ? '再点当前子件的连接位置。两件会保留原来的摆位。'
      : '已选好两侧接点。请选择连接方式。';
    group.append(prompt);
    if (tool.kind === 'connect' && !tool.parentPoint) {
      const options = state.entities.filter(e => canMount(state, e.id, sel.id)).map(e => ({ value: e.id, label: e.name }));
      group.append(propRow('父件', propSelect('connectParent', tool.parentId ?? '',
        [{ value: '', label: '在画布选择' }, ...options])));
    }
    const cancel = propBtn('connectCancel', '1', '取消');
    group.append(tool.childPoint ? propRow('',
      propBtn('connectFinish', 'fixed', '建立固定连接'),
      propBtn('connectFinish', 'movable', '建立可动关节'), cancel) : propRow('', cancel));
  }
  // PART 03 §5：出厂铆钉也进这张可操作清单（以前只列自加的点，预设件的关节看着在画布上亮着，面板里却动不了）。
  // 正被挂接用着的那颗，第一下删除只把它标成「再点确认」，第二下才真摘——摘掉会连带断开挂在它下面的件。
  for (const a of sel.anchors) {
    const used = state.mounts.filter(m => (m.parentId === sel.id && m.parentAnchorId === a.id)
      || (m.childId === sel.id && m.childAnchorId === a.id)).length;
    const del = propBtn('anchorDelete', a.id, used ? '删除接点' : '删除接点',
      used ? `这颗点正被 ${used} 处挂接用着：删掉会同时断开这些连接（零件保留）；再点一次确认，可撤销`
        : '删掉这颗空着的连接点，零件保留；可撤销');
    if (used && anchorDeleteArmed(sel.id, a.id)) {
      del.textContent = `再点一次：断开 ${used} 处`;
      del.classList.add('armed');
    }
    group.append(propRow(anchorLabel(sel, a.id),
      propBtn('anchorMove', a.id, '移动接点', '在本件上重新点选位置：出厂铆钉也能挪，挪完这条挂接改为跟随新位置；可撤销'),
      del));
  }
  return group;
}

function jointCard(sel) {
  const card = document.createElement('section');
  card.className = 'prop-card edit-card';
  const head = document.createElement('div');
  head.className = 'prop-name';
  head.textContent = '这一件的关节';
  card.append(head, connectionControls(sel));
  const asChild = state.mounts.find(m => m.childId === sel.id);
  const parent = asChild ? getEntity(asChild.parentId) : null;
  if (asChild && parent) {
    const childPoints = sel.anchors.map(a => ({ value: a.id, label: anchorLabel(sel, a.id) }));
    if (asChild.pivotOnParent) childPoints.unshift({ value: '', label: '当前转轴在父件' });
    card.append(propRow('子件接点', propSelect('pivotSelect', asChild.pivotOnParent ? '' : asChild.childAnchorId,
      childPoints, '选择子件上的接点与旋转中心，Ctrl+Z 可撤销')));
    card.append(propRow('父件接点', propSelect('parentPivotSelect', asChild.parentAnchorId,
      parent.anchors.map(a => ({ value: a.id, label: anchorLabel(parent, a.id) })), '选择父件的接点，Ctrl+Z 可撤销')));
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.className = 'chk';
    chk.checked = !asChild.rigid;
    chk.dataset.jointMotion = sel.id;
    chk.title = '关掉＝这一节改成固定连接（零件仍挂在父件上，只是不再自己摆）；打开＝恢复可动。Ctrl+Z 可撤销';
    const lab = document.createElement('label');
    lab.className = 'chk-label';
    lab.append(chk, document.createTextNode('可动'));
    card.append(propRow('', lab));
    card.append(propRow('限位°', (() => {
      const mk = edge => {
        const i = editValue('limitInput', sel.id, { min: '-180', max: '180', step: '5', placeholder: edge === 'lo' ? '-60' : '60' });
        i.dataset.edge = edge;
        i.value = String(asChild[edge] ?? '');
        i.title = edge === 'lo'
          ? '这一节关节能拧到的下限（度，0=组装时的静置姿势）；留空＝默认 ±60'
          : '这一节关节能拧到的上限（度）；只想反掰不动就把下限设 0';
        return i;
      };
      const sep = document.createElement('b');
      sep.textContent = '~';
      const wrap = document.createElement('div');
      wrap.className = 'prop-inline';
      wrap.append(mk('lo'), sep, mk('hi'));
      return wrap;
    })()));
    card.append(propRow('',
      propBtn('jointFuse', sel.id, asChild.rigid ? '恢复可动' : '改为固定', '与「可动」同一件事的按钮入口：固定＝随父件一体运动、这一节不出杆'),
      propBtn('jointDetach', sel.id, '断开挂载', '彻底脱开：这一件不再挂在父件上（不是改固定）；Ctrl+Z 可撤销')));
    const hint = document.createElement('p');
    hint.className = 'char-hint';
    hint.textContent = '红圈是可动关节，青绿虚线圈是固定连接。拖动关节标记可调整转轴。按住 Alt 可绕过推荐点。';
    card.append(hint);
  } else {
    const others = state.entities.filter(e => canMount(state, e.id, sel.id));
    const info = document.createElement('div');
    info.className = 'prop-note';
    info.textContent = sel.id === state.rootId ? '当前零件是主体。选中另一件，再以它为子件创建连接。' : '也可使用下方的推荐接点建立连接。';
    const psel = propSelect('jointParent', '', [{ value: '', label: '选父件…' },
      ...others.map(e => ({ value: e.id, label: e.name }))], '挂在哪个零件下面');
    const asel = propSelect('jointParentAnchor', '', [{ value: '', label: '铆钉…' }], '挂到父件的哪颗铆钉');
    const csel = propSelect('jointChildAnchor', sel.anchors[0]?.id ?? '',
      sel.anchors.map(a => ({ value: a.id, label: a.id })), '用本件的哪颗铆钉焊过去（=转轴）');
    psel.onchange = () => {
      const p = getEntity(psel.value);
      asel.replaceChildren(...[{ value: '', label: '铆钉…' },
        ...(p?.anchors || []).map(a => ({ value: a.id, label: a.id }))].map(o => {
        const op = document.createElement('option');
        op.value = o.value; op.textContent = o.label; return op;
      }));
    };
    card.append(info);
    if (sel.id !== state.rootId) card.append(propRow('父件', psel, asel, csel), propBtn('jointAdd', sel.id, '用推荐接点连接',
      '建立可动关节，保留零件位置。Ctrl+Z 可撤销', 'unmount-btn'));
  }
  const kids = state.mounts.filter(m => m.parentId === sel.id);
  if (kids.length) {
    const list = document.createElement('div');
    list.className = 'prop-note';
    list.textContent = `挂在这件下面的：${kids.map(m => `${partName(m.childId)}（${m.rigid ? '固定' : '可动'}）`).join('、')}`;
    card.append(list);
  }
  return card;
}

function assemblyCheckCard() {
  const { cycles, invalid, disconnected, empty, roots } = assemblyIssues();
  if (!cycles.length && !invalid.length && !disconnected.length && !empty) return null;
  const card = document.createElement('section');
  card.className = 'prop-card assembly-check';
  const title = document.createElement('h3');
  title.textContent = '登台前检查';
  card.append(title);
  const message = (label, ids) => {
    const p = document.createElement('p');
    p.textContent = ids ? `${label}：${ids.map(partName).join('、')}` : label;
    card.append(p);
  };
  if (empty) message('请先放入至少一个零件。');
  if (cycles.length) message('循环连接，请断开其中一条', cycles);
  if (invalid.length) message('无效连接或关节，请检查接点和限位', invalid);
  if (disconnected.length) message('尚未连接至主体', disconnected);
  if (!invalid.length && !cycles.length && disconnected.length) {
    if (roots === 2) {
      message('可连接后再登台，也可以将两副独立组合分开登台。');
      card.append(propBtn('stageSeparate', '1', '两副分开登台'));
    } else message('舞台最多支持两副。请先连接零件，或整理为两副完整组合。');
  }
  return card;
}

function assemblyPartBar(sel) {
  const selector = propSelect('assemblyPartSelect', sel?.id ?? '', [
    { value: '', label: '选择零件' },
    ...[...state.entities].reverse().map(e => ({ value: e.id, label: e.id === state.rootId ? `${e.name}（主体）` : e.name })),
  ], '从图层列表选择零件，包含被挡住的零件');
  const row = propRow('零件', selector);
  row.classList.add('assembly-part-select');
  if (sel) {
    const root = propBtn('partAction', 'setRootPart', sel.id === state.rootId ? '当前主体' : '设为主体');
    root.dataset.part = sel.id;
    root.disabled = sel.id === state.rootId;
    row.append(root);
  }
  return row;
}

// PART J §1/§2：三根杆＝三张整卡。左边一点颜色就是演影时那根杆的功能色，卡面写「谁 · 哪根手指 · 钉在哪儿 / 还没钉」，
// 点卡片任何一处都算选中这根杆（改版前只有那枚 18px 圆点能吃点击，剩下半张卡是死区——这就是「选了杆却像没选」）。
// 杆长这类数值收进默认收起的「高级」，面板上只留一句跟着状态走的提示；解绑/重绑都在卡上，副杆不再限定人形部位。
let rodAdvOpen = false;
let rodAlert = null;                              // 上一次落杆为什么没落上：杆位一变就作废，不挂着旧句子不动
const rodSig = () => JSON.stringify(state.rods) + '|' + state.rodSlot + '|' + (state.addControlOn ? 1 : 0);
export function setRodAlert(msg) {
  rodAlert = { msg, sig: null };
  // 调用点几乎都在 dispatch 之后——属性面板那一眼已经画完了，不等这一句就永远慢一拍。
  //   补一次重绘，让「为什么没落上」和这一步的操作同时上屏（renderAll 就是 dispatch 里跑的那一个）。
  try { renderAll(); } catch { }
}

function rodHintText(boundCount) {
  if (state.addControlOn) return '加点中：在画布上点零件表面落一个操纵点（点空白不动）。Esc 收手。';
  const slot = ROD_SLOTS[state.rodSlot] || ROD_SLOTS.main;
  const b = state.rods[state.rodSlot];
  if (rodAlert) {
    if (rodAlert.sig == null) rodAlert.sig = rodSig();
    else if (rodAlert.sig !== rodSig()) rodAlert = null;
  }
  if (rodAlert) return rodAlert.msg;
  const missing = ROD_KEYS.filter(k => !state.rods[k]);
  if (!b) return `请选择皮影上的连接位置：${slot.label}还没钉上（已钉 ${boundCount} / ${ROD_KEYS.length} 根）。`;
  const where = `${partName(b.partId)} · ${controlLabel(b.partId, b.controlId)}`;
  return missing.length
    ? `${slot.label}已钉到「${where}」；${missing.map(k => ROD_SLOTS[k].label).join('、')}还空着——点它的卡片，再去画布选连接位置。`
    : `${slot.label}已钉到「${where}」：要换位置就在画布再点一处。三根都齐了。`;
}

function rodCard(sel) {
  const card = document.createElement('section');
  card.className = 'prop-card edit-card rod-panel';
  const head = document.createElement('div');
  head.className = 'prop-name';
  head.textContent = '布置操纵杆';
  card.append(head);
  const { geoms } = designRodGeom();
  const picked = new Map(geoms.map(g => [g.pieceId, g]));
  // PART 02 §2：一件只挂一根杆（同件两点抢的是同一个关节角，看着两根、动着一根）。
  const rodParts = new Map();
  for (const key of ROD_KEYS) {
    const id = state.rods[key]?.partId;
    if (id) rodParts.set(id, [...(rodParts.get(id) || []), ROD_SLOTS[key].label]);
  }
  const boundCount = ROD_KEYS.filter(k => state.rods[k]).length;
  const list = document.createElement('div');
  list.className = 'rod-cards';
  for (const key of ROD_KEYS) {
    const slot = ROD_SLOTS[key];
    const b = state.rods[key];
    const on = state.rodSlot === key;
    const one = document.createElement('div');
    one.className = 'rod-card' + (on ? ' on' : '') + (b ? ' bound' : '');
    one.dataset.rodSlot = key;
    one.setAttribute('role', 'button');
    one.setAttribute('tabindex', '0');
    one.setAttribute('aria-pressed', String(on));
    one.style.setProperty('--rod-color', slot.color);
    one.title = on ? `正在布置${slot.label}：去画布点一个连接位置` : `改为布置${slot.label}（${slot.glove}操控）`;
    const dot = document.createElement('i');
    dot.className = 'slot-dot';
    dot.style.background = slot.color;
    dot.setAttribute('aria-hidden', 'true');
    const name = document.createElement('b');
    name.className = 'rc-name';
    name.textContent = slot.label;
    const finger = document.createElement('span');
    finger.className = 'rc-finger';
    finger.textContent = `${slot.glove}操控`;
    const stateTag = document.createElement('span');
    stateTag.className = 'rc-state';
    stateTag.dataset.rodSlotState = key;
    stateTag.textContent = b ? `已钉：${partName(b.partId)} · ${controlLabel(b.partId, b.controlId)}` : '未绑定';
    one.append(dot, name, finger, stateTag);
    if (b) {
      one.append(propBtn('rodUnbind', key, '解绑', `摘下${slot.label}：这一根回到按几何自动选杆；解绑不会被自动填回去，要恢复就再点一次连接位置或按「推荐杆位」`, 'unmount-btn joint-btn rc-btn'));
    } else {
      one.append(propBtn('rodRebind', key, '绑定这一根', `选中${slot.label}，然后在画布挑一个连接位置（副杆可钉任意零件的连接点或自加的操纵点）`, 'unmount-btn joint-btn rc-btn rc-primary'));
    }
    if (b && !picked.has(b.partId)) {
      const warn = document.createElement('i');
      warn.className = 'slot-warn';
      warn.textContent = '该件不出杆';
      warn.title = picked.size ? '这一件已刚性融合、或不在本树的可动节里：杆挂不上去，先把关节打开或换一件' : '整副还没有可动关节：先设置关节';
      one.append(warn);
    }
    if (b && (rodParts.get(b.partId) || []).length > 1) {
      const clash = document.createElement('i');
      clash.className = 'slot-warn';
      clash.textContent = '同件撞杆';
      clash.title = `${rodParts.get(b.partId).join(' / ')} 都钉在「${partName(b.partId)}」上：一根零件只挂一根杆，两处操纵点转的是同一个关节角，演影时只会有一根真的动。请给其中一根换一件。`;
      one.append(clash);
    }
    if (b && sel && b.partId === sel.id) one.classList.add('has-sel');
    list.append(one);
  }
  card.append(list);
  const actions = document.createElement('div');
  actions.className = 'prop-row rc-actions';
  actions.append(
    propBtn('addControlToggle', '1', state.addControlOn ? '收手：停止加点' : '添加操纵点',
      '连接位置不合适就在画布上自己点一处：副杆可以钉它（主杆仍只钉主体件）；Esc 退出', 'unmount-btn joint-btn' + (state.addControlOn ? ' on' : '')),
    propBtn('rodSuggest', '1', '推荐杆位', '按「主杆钉主体、两副杆挑离得最远的两个可动件末端」一次落三根杆。只是建议，不等于强制：不合适就在卡片上选那根杆、自己点位置；整步 Ctrl+Z 可撤销'),
  );
  card.append(actions);
  if (state.rods.main && state.rootId && state.rods.main.partId !== state.rootId) {
    const warn = document.createElement('p');
    warn.className = 'char-hint warn-text';
    warn.textContent = `主杆现在钉在「${partName(state.rods.main.partId)}」，但主体件是「${partName(state.rootId)}」：主杆只认主体件。`;
    card.append(warn);
  }
  const hint = document.createElement('p');
  hint.className = 'char-hint';
  hint.dataset.rodHint = '';
  hint.textContent = rodHintText(boundCount);
  card.append(hint);
  const adv = document.createElement('details');
  adv.className = 'rod-adv';
  adv.open = rodAdvOpen;
  adv.addEventListener('toggle', () => { rodAdvOpen = adv.open; });
  const sum = document.createElement('summary');
  sum.textContent = '高级：杆长与本件操纵点';
  adv.append(sum);
  const len = editValue('rodLength', state.rodSlot, { min: '0', step: '10', placeholder: '静置' });
  len.value = String(state.rods[state.rodSlot]?.length ?? '');
  len.title = '这一根杆的固定长度（像素）：演影时只绕操纵点转、不伸缩；留空＝沿用静置长度';
  adv.append(propRow('杆长（像素）', len));
  const cust = sel ? controlsOfEntity(sel.id).filter(c => c.from === 'custom') : [];
  if (cust.length) {
    const list2 = document.createElement('div');
    list2.className = 'prop-note';
    list2.textContent = `本件自加的操纵点：${cust.map(c => controlLabel(sel.id, c.id)).join('、')}`;
    adv.append(list2);
    adv.append(propRow('', ...cust.map(c => propBtn('controlDel', c.id, `删·${controlLabel(sel.id, c.id)}`,
      '删掉这个操纵点：绑在它上面的杆一起摘下；Ctrl+Z 可撤销'))));
  }
  card.append(adv);
  return card;
}
export function setLibraryMode(mode) {
  const materials = document.getElementById('library-materials');
  // PART 02 §3：素材分档——影人档（山海精怪／人形皮影／我的影人）＋素材档（主体／零件／基础图形）＋我的素材
  // PART 04 §3：再加一档「我的素材」——上传过的图存在这里，取用不必重传
  const tiers = { presets: 'library-presets', human: 'library-human', mine: 'library-mine', materials: 'library-materials-list' };
  for (const [key, id] of Object.entries(tiers)) {
    const el = document.getElementById(id);
    if (el) el.hidden = key !== mode;
  }
  materials.hidden = !(mode === 'subject' || mode === 'parts' || mode === 'shapes');
  for (const button of document.querySelectorAll('[data-library-mode]')) {
    const selected = mode === button.dataset.libraryMode;
    button.classList.toggle('on', selected);
    button.setAttribute('aria-pressed', String(selected));
  }
  if (materials.hidden) { renderMaterials(); return; }   // PART 04 §3：停在「我的素材」时也要把卡片画出来
  materials.dataset.libraryView = mode;
  document.getElementById('library-start-blank').hidden = mode !== 'subject';
  document.getElementById('library-placement-hint').textContent = mode === 'subject'
    ? '任选一件作为主体，主杆默认落在件心。也可在画布选中零件后设为主体。'
    : mode === 'shapes'
      ? '圆／方／三角一类的空形状件：拿来当底子，再往上钉零件。'
      : '点击或拖入零件自由摆放，身体素材也可以作为附属零件。';
  renderLibrary();
}

const LIBRARY_CATEGORY_NAME = new Map(LIBRARY_PART_CATEGORIES.map(c => [c.id, c.name]));
let libraryKey;
// PART 02 §2/§3：零件池合并成一张表（山海精怪＋人形皮影＋旧戏曲散件），左侧只分「主体／零件／基础图形」三档，
// 来源退成筛选条件——跨来源混搭本来就是同一批零件对象，不需要为哪一款开特例。
const brandPartIds = new Set(BRAND_CATALOG.map(p => p.id));
const libraryCategoryOf = p => (brandPartIds.has(p.id) ? brandLibraryCategory(p) : libraryCategory(p));
const shapeSection = (staged, view) => {
  const grid = document.createElement('div');
  grid.className = 'lib-grid';
  for (const s of SHAPE_CATALOG) {
    const d = document.createElement('button');
    d.className = 'lib-item is-shape';
    d.type = 'button';
    d.disabled = staged;
    d.draggable = !staged;
    d.dataset.shapeId = s.shapeId;
    d.title = view === 'subject' ? `用${s.name}作为主体` : `添加${s.name}`;
    const img = document.createElement('img');
    img.className = 'lib-thumb';
    img.src = s.thumb;
    img.alt = '';
    img.draggable = false;
    const info = document.createElement('span');
    info.textContent = s.name;
    d.append(img, info);
    grid.appendChild(d);
  }
  const section = document.createElement('section');
  section.className = 'lib-category';
  section.dataset.category = 'geometry';
  const heading = document.createElement('h3');
  const title = document.createElement('b'); title.textContent = '基础图形';
  const count = document.createElement('em'); count.textContent = `${SHAPE_CATALOG.length} 件`;
  heading.append(title, count);
  section.append(heading, grid);
  return section;
};
// 「按类型」的候选跟着当前这一档走：零件档里没有基础图形，就不该在筛选里留一个点了必定为空的选项。
function syncTypeFilter(available, selected) {
  const sel = document.getElementById('brand-type-filter');
  const keep = [...sel.options].map(o => o.value).filter(v => v && v !== selected);
  const wanted = available.filter(Boolean);
  const sameOrder = keep.length === wanted.length && keep.every((v, i) => v === wanted[i]);
  if (!sameOrder) {
    const head = sel.options[0];
    sel.replaceChildren(head, ...wanted.map(v => new Option(LIBRARY_CATEGORY_NAME.get(v) || v, v)));
  }
  sel.value = wanted.includes(selected) ? selected : '';
}
function renderLibrary() {
  const staged = state.mode === 'stage';
  const materials = document.getElementById('library-materials');
  const view = materials.dataset.libraryView;
  const characterSel = document.getElementById('brand-part-filter');
  const character = characterSel.value;
  const type = document.getElementById('brand-type-filter').value;
  const key = `${view}/${character}/${type}/${staged}`;
  if (key === libraryKey) return;
  libraryKey = key;
  syncTypeFilter(view === 'shapes' ? [] : LIBRARY_CATALOG
    .filter(p => view !== 'subject' || libraryCategoryOf(p) === 'body')
    .map(libraryCategoryOf).filter((v, i, a) => a.indexOf(v) === i), type);
  if (view === 'shapes') {
    libList.replaceChildren(shapeSection(staged, view));
    return;
  }
  const libGroups = new Map(LIBRARY_PART_CATEGORIES.map(c => [c.id, []]));
  for (const p of LIBRARY_CATALOG) {
    const group = libraryCategoryOf(p);
    if (view === 'subject' && group !== 'body') continue;
    if ((!character || p.character === character) && (!type || group === type)) libGroups.get(group).push(p);
  }
  const makeLibItem = p => {
    const d = document.createElement('button');
    d.className = 'lib-item';
    d.type = 'button';
    d.disabled = staged;
    d.draggable = !staged;
    d.dataset.partId = p.id;
    d.dataset.partSource = p.character || 'other';
    d.title = view === 'subject' ? `用${p.name}作为主体` : `添加${p.name}`;
    const img = document.createElement('img');
    img.className = 'lib-thumb';
    img.src = p.src;
    img.alt = '';
    img.loading = 'lazy';
    img.draggable = false;
    img.onerror = () => {
      img.onerror = null;
      img.src = 'data:image/svg+xml;utf8,' + encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect x="1" y="1" width="78" height="78" fill="#fffdf8" stroke="#d4c5b7" stroke-width="2" stroke-dasharray="6 5" rx="12"/></svg>');
    };
    const info = document.createElement('span');
    info.textContent = p.name;
    d.append(img, info);
    return d;
  };
  const sections = LIBRARY_PART_CATEGORIES.filter(c => libGroups.get(c.id)?.length).map(c => {
    const items = libGroups.get(c.id);
    const section = document.createElement('section');
    section.className = 'lib-category';
    section.dataset.category = c.id;
    const heading = document.createElement('h3');
    const title = document.createElement('b'); title.textContent = c.name;
    const count = document.createElement('em'); count.textContent = `${items.length} 件`;
    heading.append(title, count);
    const grid = document.createElement('div');
    grid.className = 'lib-grid';
    grid.append(...items.map(makeLibItem));
    section.append(heading, grid);
    return section;
  });
  // 主体档里基础图形仍然能用（一块空白身子照样能接零件），零件档交给「基础图形」那一档专管。
  if (!character && !type && view === 'subject') sections.push(shapeSection(staged, view));
  if (!sections.length) {
    const message = document.createElement('p');
    message.className = 'empty';
    message.textContent = '当前筛选没有零件';
    sections.push(message);
  }
  libList.replaceChildren(...sections);
}
function renderAll() {
  // PART 03 §4：属性面板每改一个数就整块重画，不接住滚动位置的话，看到一半的「高级设置」会被顶回面板最上面。
  const keepPropsScroll = propsEl ? propsEl.scrollTop : 0;
  const staged = state.mode === 'stage';
  const views = stageViews();
  renderPiecesAndRods(views);
  renderLibrary();
  renderMaterials();            // PART 04 §3：只有停在「我的素材」那一档才重画
  const sel = getEntity(state.selectedId);
  // 编辑态页签永远摆在属性面板最上面：三段共用这一块面板，不额外占 header/footer 的高度
  const head = state.mode === 'stage' ? [] : [editModeBar()];
  // PART 03 §1：底栏整条下屏后，「有零件在幕外／整副偏小」不再是一行常驻读数，而是只在真出问题时才出现的一句提醒，
  // 挂在属性面板页签正下方——原来它写在 `#st-stage` 里，谁都不看，出问题那天也照样没人看。
  if (!staged && state.entities.length) {
    const cover = calculateStageRatio(views ? [...views.values()] : state.entities, state.canvas.w, state.canvas.h);
    if (cover.ratio < 1 || !cover.pass) {
      const warn = document.createElement('p');
      warn.className = 'char-hint warn-text';
      warn.dataset.stageWarn = '';
      warn.textContent = cover.ratio < 1
        ? `有零件在幕外：整副只占幕面 ${(cover.ratio * 100).toFixed(1)}%，登台会缺一块。`
        : `整副偏小：只占幕面 ${(cover.ratio * 100).toFixed(1)}%，登台前把零件放大或挪近一些。`;
      head.push(warn);
    }
  }
  if (!staged && state.inspectBeforeStage) {
    const check = assemblyCheckCard();
    if (check) head.push(check);
  }
  if (!staged && state.entities.length) head.push(assemblyPartBar(sel));
  // 布杆态即便没选中零件也出三张卡：选杆是卡片的事，不该逼人先去画布点一下零件
  const modeCard = state.mode === 'stage' || state.editMode === 'parts'
    ? [] : [state.editMode === 'joints' ? (sel ? [jointCard(sel)] : []) : [rodCard(sel)]].flat();
  // PART J §2：布杆态只留卡片里那一句动态提示，不再另挂一条技术长句
  if (editNote && state.mode !== 'stage' && state.editMode !== 'rods') {
    const n = document.createElement('div');
    n.className = 'edit-note';
    n.dataset.editNote = '';
    n.textContent = editNote;
    modeCard.push(n);
  }
  if (!sel) {
    propsBody.replaceChildren(...head, ...modeCard, Object.assign(document.createElement('div'), { className: 'empty', textContent: '未选中零件' }));
  } else {
    // §2 界面清理：原来第一行把内部英文 id（如 dijiang-1-body）直接打在属性面板脸上。
    // 中文「名称」足够指认这一块，id 只留在数据层与探针读数里；坐标也换成中文位名。
    const rows = [
      ['名称', sel.name],
      ['横位', sel.x.toFixed(1)], ['纵位', sel.y.toFixed(1)],
      ['连接点', sel.anchors.length],
    ];
    const rowEls = rows.map(([k, v]) => {
      const d = document.createElement('div');
      d.className = 'prop-row';
      const b = document.createElement('span'); b.textContent = k;
      const val = document.createElement('b'); val.textContent = v;
      d.append(b, val);
      return d;
    });
    const rotLabel = document.createElement('span'); rotLabel.textContent = '角度';
    const rotBtn = document.createElement('button');
    rotBtn.className = 'rotate-btn mode-btn';
    rotBtn.dataset.rotate = sel.id;
    rotBtn.textContent = '拖旋';
    rotBtn.title = staged ? '登台表演中：返回组装后可用' : '进入/退出拖拽旋转模式（在画布上转，Esc 也可退出）';
    rotBtn.disabled = staged;
    const rotVal = document.createElement('b'); rotVal.textContent = `${sel.rot.toFixed(1)}°`;
    const mkRotStep = (delta, label) => {
      const b = document.createElement('button');
      b.className = 'rotate-btn';
      b.dataset.rotStep = sel.id;
      b.dataset.rotDelta = String(delta);
      b.textContent = label;
      b.title = `快速旋转 ${delta > 0 ? '+' : ''}${delta}°`;
      b.disabled = staged;
      return b;
    };
    const basicRotRow = document.createElement('div');
    basicRotRow.className = 'prop-row';
    const advRotRow = document.createElement('div');
    advRotRow.className = 'prop-row';
    const advRotLabel = document.createElement('span'); advRotLabel.textContent = '精确角度';
    const advRotInput = document.createElement('input');
    advRotInput.type = 'number'; advRotInput.className = 'rot-input'; advRotInput.step = '1';
    advRotInput.value = Math.round(sel.rot); advRotInput.dataset.rotInput = sel.id; advRotInput.disabled = staged;
    advRotRow.append(advRotLabel, advRotInput);
    basicRotRow.append(rotLabel, rotVal, mkRotStep(-15, '↺'), mkRotStep(15, '↻'), rotBtn);

    const sizeLabel = document.createElement('span'); sizeLabel.textContent = '大小';
    const mkSizeInput = (axis, val) => {
      const inp = document.createElement('input');
      inp.type = 'number'; inp.className = 'rot-input'; inp.step = '1'; inp.min = '8';
      inp.value = Math.round(val);
      inp.dataset.sizeInput = sel.id; inp.dataset.axis = axis;
      inp.disabled = staged;
      inp.title = staged ? '登台表演中：返回组装后可用' : `改这一边长（像素，≥8）；关节点跟着比例走`;
      return inp;
    };
    const xSep = document.createElement('b'); xSep.textContent = '×';
    const mkScaleBtn = (k, label) => {
      const b = document.createElement('button');
      b.className = 'rotate-btn';
      b.dataset.scaleStep = sel.id;
      b.dataset.scaleK = String(k);
      b.textContent = label;
      b.title = `整体${k > 1 ? '放大' : '缩小'} 10%（关节点跟着比例走）`;
      b.disabled = staged;
      return b;
    };
    const basicSizeRow = document.createElement('div');
    basicSizeRow.className = 'prop-row';
    const advSizeRow = document.createElement('div');
    advSizeRow.className = 'prop-row';
    const advSizeLabel = document.createElement('span'); advSizeLabel.textContent = '精确尺寸';
    basicSizeRow.append(sizeLabel, mkScaleBtn(0.9, '−'), mkScaleBtn(1.1, '+'));
    advSizeRow.append(advSizeLabel, mkSizeInput('w', sel.w), xSep, mkSizeInput('h', sel.h));

    // PART 03 §3：「离幕」这一行从拼装零件面板拿掉了——它是表演维度的推拉，不是拼一件皮影时的结构参数，
    // 而且底栏／灯影浮层里那枚全局滑杆管的就是同一份状态，两处并排只会让人先纠结该调哪一个。
    // 身份（#22）：标了身份，杆就按身份挂——主杆=躯干、手杆=末端臂/手；全不标=旧位置规矩，老作品零影响
    const roleRow = document.createElement('div');
    roleRow.className = 'prop-row';
    const rLabel = document.createElement('span'); rLabel.textContent = '身份';
    const rSel = document.createElement('select');
    rSel.className = 'role-select';
    rSel.dataset.roleInput = sel.id;
    rSel.disabled = staged;
    rSel.title = '标注这个零件的角色：登台挂杆按身份选（主杆=躯干，手杆=大臂/小臂/手里最远端那只）；「未标注」沿用旧规矩。改完下次登台生效；Ctrl+Z 可撤销';
    for (const v of ['未标注', '躯干', '头', '大臂', '小臂', '手', '腿', '足']) {
      const o = document.createElement('option');
      o.value = v === '未标注' ? '' : v; o.textContent = v;
      rSel.append(o);
    }
    rSel.value = sel.role || '';
    roleRow.append(rLabel, rSel);

    const basicCard = document.createElement('section');
    basicCard.className = 'prop-card';
    const basicHead = document.createElement('div');
    basicHead.className = 'prop-name';
    basicHead.textContent = sel.name;
    basicCard.append(basicHead, basicRotRow, basicSizeRow);

    const advanced = document.createElement('details');
    advanced.className = 'advanced-settings';
    advanced.dataset.advancedSettings = '';
    advanced.open = advancedOpen;
    // 用户手动开合要记住：面板每次改一个数都会整块重画，不接这条就等于每敲一下键「高级设置」自己缩回去。
    advanced.addEventListener('toggle', () => { advancedOpen = advanced.open; });
    const advSummary = document.createElement('summary');
    advSummary.textContent = '高级设置';
    const advancedBody = document.createElement('div');
    advancedBody.className = 'advanced-body';
    // 行序跟着上面的 rows 走：0 是「名称」（标题行已经写了这一件的中文名，面板里不再重复一遍），
    // 高级区要的是坐标与连接点这三行。写死下标曾经指到一行的内部 id，删那行时没跟着挪，界面上就多出一个「undefined」。
    advancedBody.append(rowEls[1], rowEls[2], rowEls[3], advRotRow, advSizeRow, roleRow);
    advanced.append(advSummary, advancedBody);
    // PART 03 §5＋§6：零件手活那一叠（角度/大小/复制/镜像/图层/删除零件/高级设置）只在「拼装零件」这一档上屏。
    // 以前三档共用同一块面板，切到「设置关节」「布置操纵杆」底下照旧挂着整块拼装动作，
    // 而任务书要的是每一档只干这一档的事：关节档看接点与关节，杆档看三张杆卡。
    propsBody.replaceChildren(...head, ...modeCard, ...(state.editMode === 'parts' ? [basicCard, advanced] : []));

    const asChild = state.mounts.find(m => m.childId === sel.id);
    const asParent = state.mounts.filter(m => m.parentId === sel.id);
    const mountBox = document.createElement('div');
    mountBox.className = 'mount-box';
    if (asChild) {
      const parent = getEntity(asChild.parentId);
      const info = document.createElement('div');
      if (asChild.rigid) {
        info.textContent = `已与「${parent?.name ?? asChild.parentId}」刚性融合：随父件一体运动、无杆不自摆`;
        const restore = document.createElement('button');
        restore.className = 'unmount-btn joint-btn';
        restore.dataset.restoreJoint = sel.id;
        restore.textContent = '恢复关节';
        restore.title = '把这个铆钉恢复成活动关节：零件贴回父件关节处，杆与物理一起回来；Ctrl+Z 可撤销';
        restore.disabled = staged;
        mountBox.append(info, restore);
      } else {
        info.textContent = `挂在：${parent?.name ?? asChild.parentId} 的 ${asChild.parentAnchorId} ← 本件 ${asChild.childAnchorId}`;
        const btn = document.createElement('button');
        btn.className = 'unmount-btn';
        btn.dataset.unmount = sel.id;
        btn.textContent = '解除挂载';
        btn.title = staged ? '登台表演中：返回组装后可用' : '';
        btn.disabled = staged;
        const fuse = document.createElement('button');
        fuse.className = 'unmount-btn joint-btn';
        fuse.dataset.delJoint = sel.id;
        fuse.textContent = '删除关节';
        fuse.title = '铆钉改固定：零件保留、与父件刚性融合（不是删零件——删零件用下面的按钮）；登台时这一件无杆、随父件一体运动；Ctrl+Z 可撤销';
        fuse.disabled = staged;
        // 拧转限位（#22）：这一节关节角的可动区间（度，0=静置姿势）；留空=默认 ±60；单向限位=只留一边
        const limRow = document.createElement('div');
        limRow.className = 'prop-row';
        const limLabel = document.createElement('span'); limLabel.textContent = '限位°';
        const mkLim = (edge, ph) => {
          const i = document.createElement('input');
          i.type = 'number'; i.className = 'rot-input'; i.step = '5'; i.min = '-180'; i.max = '180';
          i.placeholder = ph; i.value = String(asChild[edge] ?? '');
          i.dataset.limitInput = sel.id; i.dataset.edge = edge;
          i.disabled = staged;
          i.title = '这一节关节能拧到的下限/上限（度，0=组装时的静置姿势）：留空=默认 ±60；只想反掰不动就把下限设 0';
          return i;
        };
        const limSep = document.createElement('b'); limSep.textContent = '~';
        limRow.append(limLabel, mkLim('lo', '-60'), limSep, mkLim('hi', '60'));
        mountBox.append(info, btn, fuse, limRow);
      }
    } else {
      const info = document.createElement('div');
      info.textContent = asParent.length
        ? `子零件：${asParent.map(m => getEntity(m.childId)?.name ?? m.childId).join('、')}`
        : '未挂载';
      mountBox.append(info);
      if (!asParent.length && !headLike(sel)) {
        const hint = document.createElement('p');
        hint.className = 'char-hint';
        hint.textContent = '桨、旗、刀这类道具不用改名：选中它点上面任一只「挂杆当道具」，整件贴上手杆——杆就是桨，随杆挥动。';
        mountBox.append(hint);
      }
    }
    // #24 道具挂杆：选中任意零件（含上传图）可整件贴到左/右手杆杆身——杆就是桨，随杆一体挥动、杆照样能抓
    if (!staged) {
      const propRow = document.createElement('div');
      propRow.className = 'prop-row';
      const mkProp = side => {
        const b = document.createElement('button');
        b.className = 'unmount-btn joint-btn';
        b.dataset.propAttach = side;
        b.textContent = side === 'l' ? '挂左杆当道具' : '挂右杆当道具';
        b.title = '把这一件（桨/旗/刀…）整件贴到' + (side === 'l' ? '左' : '右') + '手杆的杆身：方向顺杆、随杆一体挥动，杆照常可抓；Ctrl+Z 可撤销';
        return b;
      };
      propRow.append(mkProp('l'), mkProp('r'));
      mountBox.append(propRow);
    }
    // #23 换头：头件可以整个拔下来换一顶——候选=零件库头件 + 已保存成品里的头件（同图不列）
    if (headLike(sel)) {
      const cands = [
        ...LIBRARY_CATALOG.filter(p => headLike(p) && p.src !== sel.src).map(p => ({ spec: `cat:${p.id}`, label: p.name })),
        ...archive.listCharacters().flatMap(c => (archive.getCharacter(c.name)?.entities || [])
          .filter(e => headLike(e) && e.src !== sel.src)
          .map(e => ({ spec: `arc:${c.name}|${e.id}`, label: `${c.name}·${e.name}` }))),
      ];
      if (cands.length) {
        const headRow = document.createElement('div');
        headRow.className = 'prop-row';
        const hLab = document.createElement('span'); hLab.textContent = '换头';
        headRow.append(hLab);
        for (const h of cands) {
          const b = document.createElement('button');
          b.className = 'unmount-btn joint-btn';
          b.textContent = h.label;
          b.dataset.swapHead = sel.id;
          b.dataset.swapSrc = h.spec;
          b.disabled = staged;
          b.title = staged ? '登台表演中：返回组装后可用'
            : `拆下这顶头、换上「${h.label}」：新头挂回同一个颈铆钉，三根杆照常；Ctrl+Z 可撤销`;
          headRow.append(b);
        }
        mountBox.append(headRow);
      }
    }
    // PART 03 §3：「添加连接点」不在拼装零件里重复一枚——它是关节动作，归「设置关节」那一档（那边已有同名按钮）。
    const delBtn = document.createElement('button');
    delBtn.className = 'unmount-btn delete-btn';
    delBtn.dataset.delete = sel.id;
    delBtn.textContent = '删除零件';
    delBtn.title = staged ? '登台表演中：返回组装后可删' : '把这个零件从画布删掉（连同它的挂接），Ctrl+Z 可撤销；组装台里按 Delete 也行';
    delBtn.disabled = staged;
    advancedBody.append(mountBox);
    if (!staged && state.editMode === 'parts') {
      const operations = document.createElement('div');
      operations.className = 'part-operations';
      const action = (type, label, step) => {
        const button = propBtn('partAction', type, label);
        button.dataset.part = sel.id;
        if (step) button.dataset.step = String(step);
        return button;
      };
      const at = state.entities.indexOf(sel);
      const up = action('orderPart', '上移一层', 1);
      const down = action('orderPart', '下移一层', -1);
      up.disabled = at === state.entities.length - 1;
      down.disabled = at === 0;
      const snap = document.createElement('input');
      snap.type = 'checkbox';
      snap.dataset.autoSnap = '';
      snap.checked = state.autoSnap;
      const hint = document.createElement('label');
      hint.className = 'chk snap-toggle';
      hint.append(snap, '自动吸附（按住 Alt 暂停）');
      operations.append(action('duplicatePart', '复制零件'), action('mirrorPart', '左右镜像'), up, down);
      basicCard.append(operations, hint);
    }
    // PART 04 §2：颜色与浓淡只挂在形状件自己身上。正式精怪素材是画好的皮子图，
    // 拿 fill 改它只会让屏幕和原画对不上，所以色板刻意不对它们出现。
    if (sel.shape && !staged) {
      const styleBox = document.createElement('div');
      styleBox.className = 'shape-style';
      const swatches = document.createElement('div');
      swatches.className = 'shape-swatches';
      const cur = String(sel.fill || SHAPE_DEFAULT_FILL).toLowerCase();
      for (const c of SHAPE_PALETTE) {
        const b = propBtn('shapeColor', c.value, '', `把这块「${sel.name}」换成${c.name}：只动这一件的颜色，Ctrl+Z 可退回来`);
        b.className = 'shape-swatch' + (String(c.value).toLowerCase() === cur ? ' on' : '');
        b.style.setProperty('--sw', c.value);
        b.dataset.shapeColorName = c.name;
        swatches.append(b);
      }
      const alpha = document.createElement('label');
      alpha.className = 'slider shape-alpha';
      const alphaName = document.createElement('span');
      alphaName.textContent = '浓淡';
      const alphaRange = document.createElement('input');
      alphaRange.type = 'range';
      alphaRange.min = '10';
      alphaRange.max = '100';
      alphaRange.step = '5';
      alphaRange.value = String(Math.round((Number.isFinite(sel.opacity) ? sel.opacity : 1) * 100));
      alphaRange.dataset.shapeAlpha = sel.id;
      alphaRange.title = '这块形状自身的透明度：调淡了能和别的形状叠出新颜色；演出、录制、回放、导出都照这份读数走';
      const alphaOut = document.createElement('output');
      alphaOut.textContent = `${alphaRange.value}%`;
      alpha.append(alphaName, alphaRange, alphaOut);
      const styleTitle = document.createElement('p');
      styleTitle.className = 'shape-style-title';
      styleTitle.textContent = '涂这块形状';
      styleBox.append(styleTitle, swatches, alpha);
      basicCard.append(styleBox);
    }
    basicCard.append(delBtn);
  }
  // PART 03 §1：这里原来是往底栏写「零件／挂载／连接点」「选中：×」「组装台·最大偏摆」「舞台覆盖率」四串读数。
  // 节点已随状态栏一起删除；覆盖率这一条改成上面那句按需出现的提醒，其余三串在面板里本来就有等价读数。
  if (propsEl) propsEl.scrollTop = keepPropsScroll;
}

// PART 04 §3：「我的素材」的卡片。图本体在 IndexedDB，列表要同步画，所以先出壳、再把缩略图回填上；
//   母本读不到的那张（库被清了）画成斜纹空壳并写明白，不假装它还好好在库里。
export function renderMaterials() {
  const grid = document.getElementById('mat-grid');
  const section = document.getElementById('library-materials-list');
  if (!grid || !section || section.hidden) return;
  const staged = state.mode === 'stage';
  const items = listMaterials();
  const empty = document.getElementById('mat-empty');
  if (empty) empty.hidden = items.length > 0;
  grid.replaceChildren(...items.map(m => {
    const card = document.createElement('div');
    card.className = 'mat-card';
    card.dataset.matId = m.id;
    const img = document.createElement('img');
    img.className = 'mat-thumb';
    img.alt = '';
    img.draggable = false;
    getMaterialData(m.id).then(src => {
      if (!card.isConnected) return;
      if (src) img.src = src;
      else { img.classList.add('lost'); img.alt = '图不在这台浏览器里了'; }
    });
    const body = document.createElement('div');
    body.className = 'mat-body';
    const name = document.createElement('b');
    name.className = 'mat-name';
    name.textContent = m.name;
    const meta = document.createElement('i');
    meta.className = 'mat-meta';
    meta.textContent = `${materialSizeText(m)}${m.used ? ` · 用过 ${m.used} 次` : ''}`;
    const actions = document.createElement('div');
    actions.className = 'mat-actions';
    const btn = (attr, text, title) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'char-btn';
      b.dataset[attr] = m.id;
      b.textContent = text;
      b.title = title;
      b.disabled = staged;
      return b;
    };
    actions.append(
      btn('matAdd', '上台', '把这张图放到造影台上，当普通零件用；可撤销'),
      btn('matSubject', '作主体', '把这张图设为这副影人的主体：主杆落在件心；可撤销'),
      btn('matRename', '改名', '就地改个名字，只影响素材库里的称呼'),
      btn('matDel', '删', '从这台浏览器删掉这张素材：已经做好的影人自带图，不会被弄坏'),
    );
    body.append(name, meta, actions);
    card.append(img, body);
    return card;
  }));
}

export function initRenderer() {
  pieceLayer = document.getElementById('layer-pieces');
  anchorLayer = document.getElementById('layer-anchors');
  selLayer = document.getElementById('layer-selection');
  propsBody = document.getElementById('props-body');
  libList = document.getElementById('lib-list');
  propsEl = document.getElementById('props');
  const svg = pieceLayer.ownerSVGElement || document.getElementById('canvas');
  svgRoot = svg;
  rodLayer = svg.querySelector('#layer-rods');
  if (!rodLayer) rodLayer = el('g', { id: 'layer-rods' });
  svg.insertBefore(rodLayer, anchorLayer);   // 杆与绿把手在皮件上方，动作再大也不会被遮没
  clear(pieceLayer); clear(anchorLayer); clear(selLayer);
}

export { renderAll };
