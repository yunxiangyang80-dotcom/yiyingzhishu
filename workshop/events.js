// 交互事件绑定器：零件库 HTML5 拖放 + 画布 Pointer 拖拽 + 关节吸附挂载 + 旋转模式。
// 登台模式（state.mode==='stage'）在同一个 pointerdown 入口上分叉到物理抓杆回路；组装分支一行不动。
import { dispatch, state, getEntity, undo, redo, jointsView, controlPool, controlLabel, anchorFaceName, bindRodTo, addControlAt, currentCharacter, canMount, assemblyIssues } from './store.js';
import { setEditNote, setRodAlert, setLibraryMode, renderMaterials, anchorDeleteArmed, armAnchorDelete } from './render.js';
import { ROD_SLOTS, ROD_KEYS, suggestRods } from './character.js';
import { entityFromBrandCatalog, headLike, libraryPartById } from './parts-catalog.js';
import { SHAPE_BY_ID, entityFromShape } from './shapes.js';
// PART 04 §3：素材的存、取、改名、删除都在 materials.js 里，这里只接界面上那几下
import { listMaterials, addMaterial, getMaterialData, removeMaterial, renameMaterial,
  materialReferrers, materialName, materialSizeText, entityFromMaterial, bumpUsage } from './materials.js';
import * as archive from './archive.js';
import { anchorWorld, checkMountDistance, rotatePoint, getEntityBBox, MOUNT_THRESHOLD } from './math-utils.js';
import { flowRot, play, stopPlay, tapBeat, isPlaying } from './timeline.js';
import { claimPointer, updateGrabAt, releaseGrab, updateBodyDrag, releaseAllGrabs, toggleFlip, designRodGeom } from './physics.js';
import { curtainBusy } from './curtain.js';
import { stageView } from './stageView.js';
import { toBasePoint, setFromGesture, slotOf } from './depth.js';
import { renderFlowFrame } from './render.js';
// PART K §2/§6：布景道具的拖拽。只 import 布景自己的读口，绝不借零件那套 dispatch 去动组装体。
import { renderScene, renderScenePanel, sceneHitAt, moveSceneItem } from './scene.js';

const NS = 'http://www.w3.org/2000/svg';

// 输入轨采样点（timeline.js 每格读它）：当前手势在哪个零件、什么模式、舞台坐标在哪
export const livePointer = { down: false, entityId: null, mode: null, x: 0, y: 0 };

// clientX/Y -> SVG 世界坐标：按 viewBox + preserveAspectRatio="xMidYMid meet" 的等比居中换算
// 演影档的视野会被 stageView 按影窗卡片比例撑开（见 stageView.js），这里必须跟着实时视野算，
// 否则鼠标点在设计区之外的幕布上会解出偏一位的坐标。
export function clientToStage(svg, cx, cy) {
  const r = svg.getBoundingClientRect();
  const { x0, y0, w, h } = stageView();
  const scale = Math.min(r.width / w, r.height / h);
  return { x: x0 + (cx - r.left - (r.width - w * scale) / 2) / scale, y: y0 + (cy - r.top - (r.height - h * scale) / 2) / scale };
}

// 屏幕点 → 基础世界点：先按离幕画面向反解（贴幕时恒等，所有存量口径逐字节不变）。
// 手、拖、旋、缩放、吸附全走这一把尺子，离幕 1.5× 的画面里「所见」才「跟手」。
function clientToBase(svg, cx, cy) {
  const p = clientToStage(svg, cx, cy);
  return toBasePoint(p.x, p.y);
}

// 一个 CSS 像素等于多少画布单位：把手认领半径（v1 的 28 CSS px）要按这个换算
export function stagePxPerCss(svg) {
  const r = svg.getBoundingClientRect();
  const v = stageView();
  const scale = Math.min(r.width / v.w, r.height / v.h) || 1;
  return 1 / scale;
}

function descendantsOf(id) {
  const out = [];
  const walk = cur => {
    for (const m of state.mounts) {
      if (m.parentId === cur) {
        const e = getEntity(m.childId);
        if (e && !out.some(d => d.id === e.id)) { out.push(e); walk(e.id); }
      }
    }
  };
  walk(id);
  return out;
}

function stageNodesOf(svg, id) {
  return {
    g: svg.querySelector(`#layer-pieces [data-entity-id="${id}"]`),
    anchors: [...svg.querySelectorAll('#layer-anchors circle')]
      .filter(c => c.dataset.anchor.startsWith(`${id}/`)),
    selRect: svg.querySelector('#layer-selection rect'),
  };
}

// 把一组 DOM 节点摆到指定 live 位姿（旋转时关节/选框要重算，不是纯平移）
function applyLivePose(entity, pose, nodes) {
  nodes.g.setAttribute('transform', `translate(${pose.x} ${pose.y}) rotate(${flowRot(entity, pose.rot)})`);
  for (const c of nodes.anchors) {
    const a = entity.anchors.find(x => x.id === c.dataset.anchor.split('/')[1]);
    const w = anchorWorld({ ...entity, ...pose }, a);
    c.setAttribute('cx', w.x);
    c.setAttribute('cy', w.y);
  }
  if (nodes.selRect) {
    const b = getEntityBBox({ ...entity, ...pose });
    nodes.selRect.removeAttribute('transform');
    nodes.selRect.setAttribute('x', b.x0 - 6);
    nodes.selRect.setAttribute('y', b.y0 - 6);
    nodes.selRect.setAttribute('width', b.x1 - b.x0 + 12);
    nodes.selRect.setAttribute('height', b.y1 - b.y0 + 12);
  }
}

// 缩放手柄拖动中的 live 更新：图/框改尺寸，关节点按新长宽等比挪位，选框和手柄跟着走
function applyLiveSize(entity, w, h, nodes) {
  const kw = w / entity.w, kh = h / entity.h;
  const b = getEntityBBox({ ...entity, w, h });
  const cx = (b.x0 + b.x1) / 2;
  for (const n of nodes.g.querySelectorAll('image, rect')) {
    n.setAttribute('x', -w / 2); n.setAttribute('y', -h / 2);
    n.setAttribute('width', w); n.setAttribute('height', h);
  }
  for (const c of nodes.anchors) {
    const a = entity.anchors.find(x => x.id === c.dataset.anchor.split('/')[1]);
    const aw = anchorWorld({ ...entity, w, h }, { lx: a.lx * kw, ly: a.ly * kh });
    c.setAttribute('cx', aw.x); c.setAttribute('cy', aw.y);
  }
  if (nodes.selRect) {
    nodes.selRect.setAttribute('x', b.x0 - 6); nodes.selRect.setAttribute('y', b.y0 - 6);
    nodes.selRect.setAttribute('width', b.x1 - b.x0 + 12); nodes.selRect.setAttribute('height', b.y1 - b.y0 + 12);
  }
  for (const hd of document.querySelectorAll(`[data-resize="${entity.id}"]`)) {
    const hx = hd.dataset.corner.endsWith('w') ? b.x0 : b.x1;
    const hy = hd.dataset.corner.startsWith('n') ? b.y0 : b.y1;
    hd.setAttribute('x', hx - 8); hd.setAttribute('y', hy - 8);
  }
  const grip = document.querySelector(`[data-rot-grip="${entity.id}"]`);
  if (grip) { grip.setAttribute('cx', cx); grip.setAttribute('cy', b.y0 - 28); }
  const stem = document.querySelector(`[data-rot-stem="${entity.id}"]`);
  if (stem) { stem.setAttribute('x1', cx); stem.setAttribute('x2', cx); stem.setAttribute('y2', b.y0 - 18); }
}

// 刚性融合（关节编辑）：这一件没有自己的手活，操作它=操作融合链顶端的父件；渲染由 rel 派生
function rigidTop(e) {
  let cur = e, guard = 0;
  while (cur && guard++ < 24) {
    const m = state.mounts.find(x => x.childId === cur.id);
    if (!m || !m.rigid) break;
    const p = getEntity(m.parentId);
    if (!p || p.id === cur.id) break;
    cur = p;
  }
  return cur;
}

// 旋转绕的是件自己的关节铆钉，不是件心：只改 rot 会把肩／肘那颗铆钉从父件上撕下来（实测 20–30px，精怪与人形同病）。
// 先把被转件钉回父铆钉，再算子件跟随；无父件／自由挂载（free）沿用件心旋转，那是用户手动解挂后的自由件。
export function pivotPoseForRotation(entity, rot) {
  const m = state.mounts.find(x => x.childId === entity.id);
  const parent = m && !m.free && getEntity(m.parentId);
  const pa = parent && parent.anchors.find(a => a.id === m.parentAnchorId);
  const ca = pa && entity.anchors.find(a => a.id === m.childAnchorId);
  if (!pa || !ca) return { x: entity.x, y: entity.y, rot };
  const pw = anchorWorld(parent, pa);
  const [ox, oy] = rotatePoint(ca.lx, ca.ly, rot);
  return { x: pw.x - ox, y: pw.y - oy, rot };
}

// 旋转父件时的后代跟随：逐层把「子关节」贴回「父关节新位置」，父不动子只平移
export function followerPosesForRotation(entity, rot) {
  const live = new Map([[entity.id, pivotPoseForRotation(entity, rot)]]);
  const queue = [entity.id];
  while (queue.length) {
    const pid = queue.shift();
    const pp = live.get(pid);
    const parent = getEntity(pid);
    for (const m of state.mounts.filter(x => x.parentId === pid)) {
      const child = getEntity(m.childId);
      if (!child || live.has(child.id)) continue;
      if (m.rigid && m.rel) {                         // 刚性件：按 rel 合成，与渲染层 viewResolver 同一条公式
        const [ox, oy] = rotatePoint(m.rel.lx, m.rel.ly, pp.rot);
        live.set(child.id, { x: pp.x + ox, y: pp.y + oy, rot: pp.rot + m.rel.lrot });
        queue.push(child.id);
        continue;
      }
      if (m.free) {
        const [x, y] = rotatePoint(child.x - parent.x, child.y - parent.y, pp.rot - parent.rot);
        live.set(child.id, { x: pp.x + x, y: pp.y + y, rot: child.rot });
        queue.push(child.id);
        continue;
      }
      const pa = parent.anchors.find(a => a.id === m.parentAnchorId);
      const ca = child.anchors.find(a => a.id === m.childAnchorId);
      if (!pa || !ca) continue;
      const pw = anchorWorld(pp, pa);
      const [ox, oy] = rotatePoint(ca.lx, ca.ly, child.rot);
      live.set(child.id, { x: pw.x - ox, y: pw.y - oy, rot: child.rot });
      queue.push(child.id);
    }
  }
  return live;   // 含被转件自己那份「钉回父铆钉」的位姿：调用方只管铺开这张表
}

function findSnap(entity, x, y) {
  let best = null;
  if (entity.id === state.rootId || state.mounts.some(m => m.childId === entity.id && m.free)) {
    return { x, y, snap: null };
  }
  for (const other of state.entities) {
    if (!canMount(state, other.id, entity.id)) continue;
    for (const pa of other.anchors) {
      const pw = anchorWorld(other, pa);
      for (const ca of entity.anchors) {
        const cw = anchorWorld({ ...entity, x, y }, ca);
        const m = checkMountDistance(cw, pw, MOUNT_THRESHOLD);
        if (m.pass && (!best || m.dist < best.dist)) best = { parent: other, pa, ca, pw, cw };
      }
    }
  }
  if (!best) return { x, y, snap: null };
  return {
    x: x + best.pw.x - best.cw.x,
    y: y + best.pw.y - best.cw.y,
    snap: {
      parentId: best.parent.id, childId: entity.id,
      parentAnchorId: best.pa.id, childAnchorId: best.ca.id,
      at: best.pw,
    },
  };
}

function rotateAssembly(entity, rot) {
  dispatch({ type: 'transformParts', poses: [[entity.id, pivotPoseForRotation(entity, rot)], ...followerPosesForRotation(entity, rot)] });
}

function surfacePoint(entity, point) {
  if (!entity) return null;
  const [lx, ly] = rotatePoint(point.x - entity.x, point.y - entity.y, -entity.rot);
  return Math.abs(lx) <= entity.w / 2 + 1 && Math.abs(ly) <= entity.h / 2 + 1
    ? { lx: Math.round(lx * 10) / 10, ly: Math.round(ly * 10) / 10 } : null;
}

const setConnectionTool = tool => dispatch({ type: 'setConnectionTool', tool });
function pickConnectionPoint(svg, ev, tool) {
  const hit = ev.target.closest('[data-entity-id]');
  const marker = ev.target.closest('[data-connection-point]');
  const hitId = marker?.dataset.connectionPart ?? hit?.dataset.entityId;
  const pickingChild = tool.kind === 'connect' && !!tool.parentPoint;
  if (pickingChild && tool.childPoint) return;
  const id = tool.kind !== 'connect' ? tool.partId
    : pickingChild ? tool.childId : (tool.parentId || hitId);
  const part = getEntity(id);
  if (tool.kind === 'connect' && !pickingChild && !canMount(state, id, tool.childId)) {
    setEditNote('请选择另一件作为父件。子件及其后代会造成循环连接。');
    return;
  }
  const position = surfacePoint(part, clientToBase(svg, ev.clientX, ev.clientY));
  const anchorId = marker?.dataset.connectionPart === id ? marker.dataset.connectionPoint : undefined;
  const anchor = anchorId && part?.anchors.find(a => a.id === anchorId);
  if (!position && !anchor) { setEditNote('请在指定零件的范围内点选。'); return; }
  if (tool.kind === 'connect') {
    const p = anchor ? { anchorId, lx: anchor.lx, ly: anchor.ly } : position;
    setConnectionTool(pickingChild ? { ...tool, childPoint: p } : { ...tool, parentId: id, parentPoint: p });
    setEditNote(null);
  } else {
    const local = anchor ? { lx: anchor.lx, ly: anchor.ly } : position;
    dispatch({ type: tool.kind === 'add' ? 'addAnchor' : 'moveAnchor', id, anchorId: tool.anchorId, ...local });
    setConnectionTool(null);
    setEditNote(tool.kind === 'add' ? '已添加自定义连接点。' : '连接点已移动，零件位置保留。');
  }
}

function drawSnapRing(snapLayer, at) {
  snapLayer.replaceChildren();
  const ring = document.createElementNS(NS, 'circle');
  ring.setAttribute('cx', at.x);
  ring.setAttribute('cy', at.y);
  ring.setAttribute('r', 14);
  ring.setAttribute('fill', 'none');
  ring.setAttribute('stroke', '#7fd4e8');
  ring.setAttribute('stroke-width', 3);
  ring.setAttribute('stroke-dasharray', '6 4');
  ring.setAttribute('pointer-events', 'none');
  snapLayer.appendChild(ring);
}

export function bindCanvasEvents(svg) {
  const snapLayer = svg.querySelector('#layer-snap');
  let drag = null;
  let rotModeId = null;
  let rotate = null;
  let rsz = null;
  let jointDrag = null;                                   // 设置关节态：拽关节标记换转轴
  let rodDrag = null;                                     // 布置操纵杆态：拽杆根换落点
  let sceneDrag = null;                                   // PART K §6：台上摆布景——只写 state.scene，不碰零件
  const stageTouches = new Map();                          // pointerId → {kind:'rod'|'body', pieceId}

  // 编辑态的可吸附目标：关节标记只认这一对父子件自己的铆钉，杆根认全场操纵点。
  // 量的是画布坐标的欧氏距离，比零件吸附的口径宽一点——标记本来就小，够得着比准更要紧。
  const EDIT_SNAP_R = 30;
  const jointTargets = childId => {
    const j = jointsView().find(x => x.childId === childId);
    if (!j) return [];
    const out = [];
    for (const [ent, owner] of [[getEntity(childId), 'child'], [getEntity(j.parentId), 'parent']]) {
      if (!ent) continue;
      for (const a of ent.anchors || []) {
        const w = anchorWorld(ent, a);
        out.push({ owner, anchorId: a.id, x: w.x, y: w.y });
      }
    }
    return out;
  };
  const controlTargets = () => controlPool().map(c => {
    const e = getEntity(c.partId);
    if (!e) return null;
    const w = anchorWorld(e, { lx: c.lx, ly: c.ly });
    return { c, x: w.x, y: w.y };
  }).filter(Boolean);
  const nearest = (list, x, y) => list.reduce((best, t) => {
    const d = Math.hypot(t.x - x, t.y - y);
    return d < EDIT_SNAP_R && (!best || d < best.d) ? { t, d } : best;
  }, null);

  const setRotMode = id => {
    rotModeId = id;
    rotate = null;
    svg.style.cursor = id ? 'crosshair' : '';
  };
  const setAddAnchorMode = on => {
    if (on) setRotMode(null);
    setConnectionTool(on && state.selectedId ? { kind: 'add', partId: state.selectedId } : null);
  };

  // 松手只有一个出口：抓取表、物理层、livePointer 三处一起清，绝不留死抓取
  const releaseTouch = pid => {
    if (!stageTouches.has(pid)) return false;
    stageTouches.delete(pid);
    releaseGrab(pid);
    if (!stageTouches.size) Object.assign(livePointer, { down: false, entityId: null, mode: null });
    return true;
  };
  const releaseAllTouches = () => {
    if (stageTouches.size || state.mode === 'stage') {
      for (const pid of [...stageTouches.keys()]) releaseTouch(pid);
      stageTouches.clear();
      releaseAllGrabs();
      Object.assign(livePointer, { down: false, entityId: null, mode: null });
    }
  };

  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') {
      if (state.mode === 'stage') { releaseAllTouches(); return; }   // 登台的 Esc 只退抓取，不动编辑模式
      if (rotModeId) setRotMode(null);
      if (state.connectionTool) setConnectionTool(null);
      if (state.addControlOn) dispatch({ type: 'setAddControlMode', on: false });   // 布杆态的「加点」也认 Esc
    }
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z') {
      ev.preventDefault();
      (ev.shiftKey ? redo : undo)();
      return;
    }
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(ev.target?.tagName);
    if ((ev.key === 'Delete' || ev.key === 'Backspace') && !typing && state.mode === 'assemble' && state.selectedId) {
      ev.preventDefault();                     // 组装台：删掉选中件（含其挂接），setPose 之外也进了撤销栈，Ctrl+Z 可回
      dispatch({ type: 'removeEntity', id: state.selectedId });
      return;
    }
    if ((ev.key === 'f' || ev.key === 'F') && !typing && state.mode === 'stage') {
      ev.preventDefault();                         // #23 翻面转身：F 键翻最近操作的那一副
      toggleFlip(null);
      return;
    }
    if (ev.code === 'Space' && !typing) {
      ev.preventDefault();                       // 空格=播放/暂停（1.0 L4693 代理按钮点击的等价物）
      isPlaying() ? stopPlay() : play();
      return;
    }
    if ((ev.key === 'k' || ev.key === 'K') && !typing && isPlaying()) tapBeat();   // 播放中跟敲落拍
  });

  svg.addEventListener('pointerdown', ev => {
    if (curtainBusy() && ev.isTrusted) return;      // 幕布转场窗口：真人点击一律不响应（合成事件放行给存量探针）
    if (state.mode === 'stage') {
      const p = clientToBase(svg, ev.clientX, ev.clientY);
      // PART K §6：幕布面板开着＝布景编辑态。这时台面上先认布景道具，让它能直接拖动；
      //   布景不是皮影，这一步只写 state.scene，绝不进 entities/mounts，也不给它绑杆。面板一关就交还操纵杆。
      const sc = sceneHitAt(ev.clientX, ev.clientY);
      if (sc) {
        ev.preventDefault();
        try { svg.setPointerCapture(ev.pointerId); } catch {}
        sceneDrag = { id: sc.id, offX: sc.x - p.x, offY: sc.y - p.y, x0: p.x, y0: p.y, moved: 0 };
        dispatch({ type: 'sceneSelect', id: sc.id });
        renderScenePanel();
        return;
      }
      const c = claimPointer(ev.pointerId, p.x, p.y, stagePxPerCss(svg));
      if (c) {
        ev.preventDefault();
        try { svg.setPointerCapture(ev.pointerId); } catch {}
        stageTouches.set(ev.pointerId, c);
        Object.assign(livePointer, { down: true, entityId: c.pieceId, mode: c.kind, x: p.x, y: p.y });
      } else {
        dispatch({ type: 'select', id: null });   // 什么都不认：只是取消选中，登台模式改不动结构
      }
      return;
    }
    if (state.connectionTool && ev.button === 0) {
      ev.preventDefault();
      pickConnectionPoint(svg, ev, state.connectionTool);
      return;
    }
    // 造影台编辑态①：关节标记 / 杆位落点画在最上层，先认它们，再走零件手活
    const marker = ev.target.closest('[data-joint-marker]');
    if (marker) {
      const childId = marker.dataset.jointMarker;
      ev.preventDefault();
      try { svg.setPointerCapture(ev.pointerId); } catch {}
      const p0 = clientToBase(svg, ev.clientX, ev.clientY);
      jointDrag = { childId, g: marker, x0: p0.x, y0: p0.y, moved: 0, hit: null };
      Object.assign(livePointer, { down: true, entityId: childId, mode: 'joint', x: p0.x, y: p0.y });
      return;
    }
    const ctl = ev.target.closest('[data-control]');
    if (ctl && state.editMode === 'rods') {
      const key = state.rodSlot;                                  // PART J §1：落哪根＝此刻选中的那根，绝不背后改槽
      const partId = ctl.dataset.controlPart;                      // 加点态也一样：点到现成的圈就是落杆（面板上那句话就是这么说的）

      const r = bindRodTo(key, { partId, controlId: ctl.dataset.control });
      setRodAlert(r.ok
        ? `${ROD_SLOTS[key].label}已钉到「${getEntity(partId)?.name ?? ''} · ${controlLabel(partId, ctl.dataset.control)}」`
        : r.error);
      if (!r.ok) renderRefresh();
      return;
    }
    const root = ev.target.closest('[data-rod-root]');
    if (root && state.editMode === 'rods') {
      const key = root.dataset.rodRoot;
      ev.preventDefault();
      try { svg.setPointerCapture(ev.pointerId); } catch {}
      const p0 = clientToBase(svg, ev.clientX, ev.clientY);
      rodDrag = { key, g: root, x0: p0.x, y0: p0.y, moved: 0, hit: null };
      dispatch({ type: 'setRodSlot', key });
      return;
    }
    // 选框手柄优先：它们不在零件组里，走通用命中会被当成空白取消选中
    const grip = ev.target.closest('[data-rot-grip]');
    const cornerH = ev.target.closest('[data-resize]');
    if (grip || (cornerH && !rotModeId)) {
      const rawEnt = getEntity(grip ? grip.dataset.rotGrip : cornerH.dataset.resize);
      const entity = grip ? rigidTop(rawEnt) : rawEnt;    // 旋转手柄落在融合件上=转它的父件；缩放手柄仍改融合件自己大小
      if (entity) {
        ev.preventDefault();
        try { svg.setPointerCapture(ev.pointerId); } catch {}
        const p = clientToBase(svg, ev.clientX, ev.clientY);
        if (grip) {
          rotate = {
            entity,
            nodes: stageNodesOf(svg, entity.id),
            startAngle: Math.atan2(p.y - entity.y, p.x - entity.x) * 180 / Math.PI,
            startRot: entity.rot,
          };
          Object.assign(livePointer, { down: true, entityId: entity.id, mode: 'rotate', x: p.x, y: p.y });
        } else {
          rsz = { entity, corner: cornerH.dataset.corner, x0: p.x, y0: p.y, w0: entity.w, h0: entity.h, nodes: stageNodesOf(svg, entity.id) };
          Object.assign(livePointer, { down: true, entityId: entity.id, mode: 'resize', x: p.x, y: p.y });
        }
        return;
      }
    }
    const hit = ev.target.closest('[data-entity-id]');
    const id = hit ? hit.dataset.entityId : null;
    if (id !== state.selectedId) dispatch({ type: 'select', id });
    if (!id) return;
    const entity = getEntity(id);
    ev.preventDefault();
    try { svg.setPointerCapture(ev.pointerId); } catch {}
    const p = clientToBase(svg, ev.clientX, ev.clientY);

    const target = rigidTop(entity);                      // 融合件的手活一律交还给链顶父件
    if (state.editMode === 'rods' && state.addControlOn) {  // 布杆态的加点：落点按未旋转件面的本地坐标算，与铆钉同口径
      const [lx, ly] = rotatePoint(p.x - entity.x, p.y - entity.y, -(entity.rot ?? 0));
      const c = addControlAt(entity.id, Math.round(lx * 10) / 10, Math.round(ly * 10) / 10);
      setEditNote(c ? `加了操纵点 ${c.label}：虚线圈亮起来就是它，点一下落当前这根杆` : '这里落不下点：先选中一个零件');
      if (!c) renderRefresh();
      return;
    }
    if (rotModeId === target.id) {
      rotate = {
        entity: target,
        nodes: stageNodesOf(svg, target.id),
        startAngle: Math.atan2(p.y - target.y, p.x - target.x) * 180 / Math.PI,
        startRot: target.rot,
      };
      Object.assign(livePointer, { down: true, entityId: target.id, mode: 'rotate', x: p.x, y: p.y });
      return;
    }

    drag = {
      entity: target,
      offX: target.x - p.x,
      offY: target.y - p.y,
      nodes: stageNodesOf(svg, target.id),
      followers: descendantsOf(target.id).map(e => ({ entity: e, nodes: stageNodesOf(svg, e.id) })),
      snap: null,
      dx: 0,
      dy: 0,
    };
    Object.assign(livePointer, { down: true, entityId: target.id, mode: 'drag', x: p.x, y: p.y });
  });

  svg.addEventListener('pointermove', ev => {
    if (sceneDrag) {                                        // 台上摆布景：位置只进 state.scene，皮影与杆一个都不动
      const p = clientToBase(svg, ev.clientX, ev.clientY);
      sceneDrag.moved = Math.max(sceneDrag.moved, Math.hypot(p.x - sceneDrag.x0, p.y - sceneDrag.y0));
      moveSceneItem(sceneDrag.id, p.x + sceneDrag.offX, p.y + sceneDrag.offY);
      renderScene();
      return;
    }
    const c = stageTouches.get(ev.pointerId);
    if (c) {                                                // 登台抓杆：位置只进物理层，不进 store
      const p = clientToBase(svg, ev.clientX, ev.clientY);
      Object.assign(livePointer, { x: p.x, y: p.y });
      if (c.kind === 'rod') updateGrabAt(ev.pointerId, p.x, p.y);
      else updateBodyDrag(ev.pointerId, p.x, p.y);
      return;
    }
    const p = clientToBase(svg, ev.clientX, ev.clientY);
    if (drag || rotate || rsz) Object.assign(livePointer, { x: p.x, y: p.y });

    if (jointDrag) {                                       // 拽关节：标记跟着手，够到铆钉就贴上去给预览
      jointDrag.moved = Math.max(jointDrag.moved, Math.hypot(p.x - jointDrag.x0, p.y - jointDrag.y0));
      const hit = ev.altKey ? null : nearest(jointTargets(jointDrag.childId), p.x, p.y);
      jointDrag.hit = hit && hit.t;
      const gx = jointDrag.hit ? jointDrag.hit.x : p.x, gy = jointDrag.hit ? jointDrag.hit.y : p.y;
      jointDrag.g.setAttribute('transform', `translate(${gx} ${gy})`);
      jointDrag.g.classList.toggle('snapped', !!jointDrag.hit);
      return;
    }
    if (rodDrag) {                                         // 拽杆根：同上，认全场操纵点
      rodDrag.moved = Math.max(rodDrag.moved, Math.hypot(p.x - rodDrag.x0, p.y - rodDrag.y0));
      const hit = nearest(controlTargets(), p.x, p.y);
      rodDrag.hit = hit && hit.c;
      const at = rodDrag.hit ? anchorWorld(getEntity(rodDrag.hit.partId), { lx: rodDrag.hit.lx, ly: rodDrag.hit.ly }) : { x: p.x, y: p.y };
      rodDrag.g.setAttribute('cx', at.x);
      rodDrag.g.setAttribute('cy', at.y);
      rodDrag.g.classList.toggle('snapped', !!rodDrag.hit);
      return;
    }

    if (rsz) {
      const sx = rsz.corner.endsWith('e') ? 1 : rsz.corner.endsWith('w') ? -1 : 0;
      const sy = rsz.corner.startsWith('s') ? 1 : rsz.corner.startsWith('n') ? -1 : 0;
      let w = Math.max(8, rsz.w0 + 2 * sx * (p.x - rsz.x0));
      let h = Math.max(8, rsz.h0 + 2 * sy * (p.y - rsz.y0));
      if (ev.shiftKey) {                       // Shift：按相对变化更大的那条边定比例，两轴同步缩放
        const r = Math.max((w - rsz.w0) / rsz.w0, (h - rsz.h0) / rsz.h0);
        w = Math.max(8, rsz.w0 * (1 + r));
        h = Math.max(8, rsz.h0 * (1 + r));
      }
      rsz.w = w; rsz.h = h;
      applyLiveSize(rsz.entity, w, h, rsz.nodes);
      return;
    }

    if (rotate) {
      const angle = Math.atan2(p.y - rotate.entity.y, p.x - rotate.entity.x) * 180 / Math.PI;
      const rot = rotate.startRot + (angle - rotate.startAngle);
      rotate.rot = rot;
      applyLivePose(rotate.entity, pivotPoseForRotation(rotate.entity, rot), rotate.nodes);
      const live = followerPosesForRotation(rotate.entity, rot);
      for (const [fid, pose] of live) {
        applyLivePose(getEntity(fid), pose, stageNodesOf(svg, fid));
      }
      return;
    }

    if (!drag) return;
    const x = p.x + drag.offX, y = p.y + drag.offY;
    const result = state.autoSnap && !ev.altKey ? findSnap(drag.entity, x, y) : { x, y, snap: null };
    drag.snap = result.snap;
    if (result.snap) drawSnapRing(snapLayer, result.snap.at);
    else snapLayer.replaceChildren();

    drag.dx = result.x - drag.entity.x;
    drag.dy = result.y - drag.entity.y;
    const t = `translate(${drag.dx} ${drag.dy})`;
    drag.nodes.g.setAttribute('transform', `translate(${result.x} ${result.y}) rotate(${flowRot(drag.entity, drag.entity.rot)})`);
    for (const a of drag.nodes.anchors) a.setAttribute('transform', t);
    if (drag.nodes.selRect) drag.nodes.selRect.setAttribute('transform', t);
    for (const f of drag.followers) {
      f.nodes.g.setAttribute('transform', `translate(${f.entity.x + drag.dx} ${f.entity.y + drag.dy}) rotate(${flowRot(f.entity, f.entity.rot)})`);
      for (const a of f.nodes.anchors) a.setAttribute('transform', t);
      if (f.nodes.selRect) f.nodes.selRect.setAttribute('transform', t);
    }
  });

  svg.addEventListener('pointerup', ev => {
    if (sceneDrag) {
      sceneDrag = null;
      renderScene();
      renderScenePanel();
      return;
    }
    if (releaseTouch(ev.pointerId)) return;
    const up = { down: false, entityId: null, mode: null };
    if (jointDrag) {
      const { childId, hit, moved } = jointDrag;
      jointDrag = null;
      Object.assign(livePointer, up);
      if (moved < 4) { dispatch({ type: 'select', id: childId }); return; }   // 只点不拖＝选中这一件
      if (!hit) {
        const point = surfacePoint(getEntity(childId), clientToBase(svg, ev.clientX, ev.clientY));
        if (point) dispatch({ type: 'placeJointPivot', childId, ...point });
        else renderRefresh();
        return;
      }
      dispatch({ type: 'moveJoint', childId, anchorId: hit.anchorId, owner: hit.owner });
      const j = jointsView().find(x => x.childId === childId);
      setEditNote(hit.owner === 'parent'
        ? `焊接点挪到「${getEntity(j?.parentId)?.name ?? j?.parentId}」的 ${anchorFaceName(j?.parentId, hit.anchorId)}`
        : `转轴换成本件的 ${anchorFaceName(childId, hit.anchorId)}：这一节从此绕它转`);
      return;
    }
    if (rodDrag) {
      const { key, hit, moved } = rodDrag;
      rodDrag = null;
      Object.assign(livePointer, up);
      if (moved < 4) { dispatch({ type: 'setRodSlot', key }); renderRefresh(); return; }
      if (!hit) { renderRefresh(); return; }
      const r = bindRodTo(key, { partId: hit.partId, controlId: hit.id });
      setRodAlert(r.ok
        ? `${ROD_SLOTS[key].label}挪到「${getEntity(hit.partId)?.name ?? ''} · ${controlLabel(hit.partId, hit.id)}」`
        : r.error);
      if (!r.ok) renderRefresh();
      return;
    }
    if (rsz) {
      const { entity, w, h } = rsz;
      rsz = null;
      Object.assign(livePointer, up);
      const nw = Math.round(w ?? entity.w), nh = Math.round(h ?? entity.h);
      if (nw !== entity.w || nh !== entity.h) dispatch({ type: 'setPose', id: entity.id, patch: { w: nw, h: nh } });
      else renderRefresh();
      return;
    }
    if (rotate) {
      const { entity, rot } = rotate;
      rotate = null;
      Object.assign(livePointer, up);
      if (rot !== undefined) {
        const finalRot = Math.round(rot);
        rotateAssembly(entity, finalRot);
      }
      return;
    }
    if (!drag) return;
    const { entity, followers } = drag;
    const p = clientToBase(svg, ev.clientX, ev.clientY);
    const rawX = p.x + drag.offX, rawY = p.y + drag.offY;
    const { x, y, snap } = state.autoSnap && !ev.altKey && Math.hypot(rawX - entity.x, rawY - entity.y) > 1
      ? findSnap(entity, rawX, rawY) : { x: rawX, y: rawY, snap: null };
    const dx = x - entity.x;
    const dy = y - entity.y;
    drag = null;
    Object.assign(livePointer, up);
    snapLayer.replaceChildren();
    if (dx || dy || snap) dispatch({ type: 'transformParts', snap, poses: [[entity.id, { x, y }],
      ...followers.map(({ entity: child }) => [child.id, { x: child.x + dx, y: child.y + dy }])] });
  });

  svg.addEventListener('pointercancel', ev => {
    releaseTouch(ev.pointerId);                            // 登台抓取先退场，剩下的才是组装台的取消
    Object.assign(livePointer, { down: false, entityId: null, mode: null });
    if (sceneDrag) { sceneDrag = null; renderScene(); renderScenePanel(); return; }
    if (rsz) { rsz = null; renderRefresh(); return; }
    if (rotate) { rotate = null; renderRefresh(); return; }
    if (jointDrag) { jointDrag = null; renderRefresh(); return; }
    if (rodDrag) { rodDrag = null; renderRefresh(); return; }
    if (!drag) return;
    const id = drag.entity.id;
    drag = null;
    snapLayer.replaceChildren();
    dispatch({ type: 'select', id });
  });

  // 指针离窗（捕获被系统收回）：同样只有一条退场路
  svg.addEventListener('lostpointercapture', ev => { releaseTouch(ev.pointerId); if (sceneDrag) { sceneDrag = null; renderScene(); renderScenePanel(); } });
  window.addEventListener('blur', releaseAllTouches);

  const renderRefresh = () => dispatch({ type: 'select', id: state.selectedId });

  svg.addEventListener('contextmenu', ev => {
    if (state.mode === 'stage') {                          // 登台：右键只松手，不解挂
      ev.preventDefault();
      releaseAllTouches();
      return;
    }
    const hit = ev.target.closest('[data-entity-id]');
    if (!hit) return;
    ev.preventDefault();
    dispatch({ type: 'unmount', childId: hit.dataset.entityId });
  });

  return {
    toggleRotateMode(id) {
      const top = rigidTop(getEntity(id));               // 融合件的拖旋模式实际开在链顶父件上
      const targetId = top ? top.id : id;
      setRotMode(rotModeId === targetId ? null : targetId);
      return rotModeId;
    },
    isRotateMode: () => rotModeId,
    toggleAddAnchorMode() { setAddAnchorMode(state.connectionTool?.kind !== 'add'); return state.connectionTool?.kind === 'add'; },
    isAddAnchorMode: () => state.connectionTool?.kind === 'add',
    releaseStageTouches: releaseAllTouches,
    stageTouchCount: () => stageTouches.size,
  };
}

export function bindLibraryDrag(libList) {
  const asSubject = () => libList.closest('[data-library-view]').dataset.libraryView === 'subject';
  libList.addEventListener('dragstart', ev => {
    const item = ev.target.closest('[data-part-id]');
    const shape = ev.target.closest('[data-shape-id]');
    if (shape) {
      ev.dataTransfer.setData('application/x-piying-shape', shape.dataset.shapeId);
      if (asSubject()) ev.dataTransfer.setData('application/x-piying-subject', '1');
      ev.dataTransfer.effectAllowed = 'copy';
      return;
    }
    if (!item) return;
    ev.dataTransfer.setData('text/plain', item.dataset.partId);
    if (asSubject()) ev.dataTransfer.setData('application/x-piying-subject', '1');
    ev.dataTransfer.effectAllowed = 'copy';
  });
  libList.addEventListener('click', ev => {
    if (state.mode === 'stage') return;
    const shapeCard = ev.target.closest('[data-shape-id]');
    const item = shapeCard ? SHAPE_BY_ID.get(shapeCard.dataset.shapeId)
      : libraryPartById(ev.target.closest('[data-part-id]')?.dataset.partId);
    if (!item) return;
    const root = getEntity(state.rootId);
    const { x, y } = dropPoint(item, root);
    addLibraryPart(item, x, y, asSubject());
  });
}

// 自由创作要连点十几下素材：落点如果永远算在同一个位置，第二件起就全被前一件盖住，
// 看着像「点了没反应」。以主体右侧为锚，按台上已有件数错开一格（每行三件，摆满换下一行），
// 并夹在画布内——拖放落点仍按人放的位置，不走这里。
function dropPoint(item, root) {
  const { w, h } = state.canvas;
  if (!root) return { x: w / 2, y: h / 2 };
  const at = Math.max(0, state.entities.length - 1);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  return {
    x: clamp(root.x + (root.w + (item.w || 150)) / 2 + 24 + (at % 3 - 1) * 74, 70, w * .9),
    y: clamp(root.y + 44 + Math.floor(at / 3) * 74, 60, h * .88),
  };
}

function announceSubject() {
  const message = assemblyIssues().disconnected.length
    ? '已更换主体，主杆已改绑。其他零件仍在原位，可在「设置关节」中连接到新主体。'
    : '主体已选定，主杆已落在件心。';
  setEditNote(message);
}

function addLibraryPart(part, x, y, asRoot) {
  const chooseRoot = asRoot || !state.rootId;
  const entity = part.d ? entityFromShape(part, x, y) : entityFromBrandCatalog(part, x, y);
  if (!dispatch({ type: 'addEntity', entity, asRoot })) return;
  if (chooseRoot) {
    dispatch({ type: 'setEditMode', editMode: 'parts' });
    setLibraryMode('parts');
    announceSubject();
  }
}

export function bindCanvasDrop(svg) {
  svg.addEventListener('dragover', ev => {
    if (!ev.dataTransfer.types.includes('text/plain') && !ev.dataTransfer.types.includes('application/x-piying-shape')) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = 'copy';
  });
  svg.addEventListener('drop', ev => {
    ev.preventDefault();
    const asRoot = ev.dataTransfer.getData('application/x-piying-subject') === '1';
    const { x, y } = clientToBase(svg, ev.clientX, ev.clientY);
    const shapeId = ev.dataTransfer.getData('application/x-piying-shape');
    if (shapeId) {
      const shape = SHAPE_BY_ID.get(shapeId);
      if (shape) addLibraryPart(shape, x, y, asRoot);
      return;
    }
    const part = libraryPartById(ev.dataTransfer.getData('text/plain'));
    if (!part) return;
    addLibraryPart(part, x, y, asRoot);
  });
}

// #23 换头：从零件库或已保存成品里挑一顶头，抽掉旧头、新头顶到同一颈铆钉上（一步 Ctrl+Z 可回）
function swapToHead(oldId, spec) {
  const old = getEntity(oldId);
  if (!old || !headLike(old)) return;
  const m = state.mounts.find(x => x.childId === oldId);
  const parent = m ? getEntity(m.parentId) : null;
  let tpl = null;
  if (spec.startsWith('cat:')) {
    const item = libraryPartById(spec.slice(4));
    if (item) tpl = entityFromBrandCatalog(item, 0, 0);     // 位置稍后按铆钉算
  } else if (spec.startsWith('arc:')) {
    const [charName, entId] = spec.slice(4).split('|');
    const se = archive.getCharacter(charName)?.entities.find(e => e.id === entId);
    if (se) {
      tpl = structuredClone(se);
      let n = 1;
      while (state.entities.some(e => e.id === `${se.id}-s${n}`)) n++;
      tpl.id = `${se.id}-s${n}`;
    }
  }
  if (!tpl) return;
  tpl.role = '头';
  const anchors = tpl.anchors || [];
  const ca = anchors.length ? anchors.reduce((a, b) => (b.ly > a.ly ? b : a)) : null;   // 脖子=最低的铆钉
  const pa = parent ? parent.anchors.find(a => a.id === m.parentAnchorId) : null;
  let x = old.x, y = old.y;
  let nm = null;
  if (pa && ca) {                                           // 与 restoreJoint 同一把尺：子铆钉贴回父铆钉世界位
    const pw = anchorWorld(parent, pa);
    const [dx, dy] = rotatePoint(ca.lx, ca.ly, old.rot || 0);
    x = pw.x - dx; y = pw.y - dy;
    nm = { childId: tpl.id, childAnchorId: ca.id, parentId: parent.id, parentAnchorId: pa.id };
  }
  dispatch({ type: 'swapHead', oldId, entity: { ...tpl, x, y, rot: old.rot || 0 }, mount: nm });
}

// #24 道具挂杆：选中的零件整件贴到手杆杆身（"杆就是桨"）——顶端铆钉落在杆 55% 处、
// 长轴顺杆向，一步刚性融合：随杆一体挥动、杆照样能抓、一次 Ctrl+Z 可撤。
function attachProp(side) {
  if (state.mode === 'stage') return;
  const sel = getEntity(state.selectedId);
  const dg = designRodGeom();                                // 与登台选杆同一算法的设计态（θ=0）
  if (!sel || dg.picks.length < 3) return;
  const handId = dg.picks[side === 'l' ? 1 : 2];             // picks=[主杆, 左手杆, 右手杆]
  const parent = getEntity(handId);
  const g = dg.geoms.find(x => x.pieceId === handId);
  if (!parent || !g) return;
  const anchors = sel.anchors || [];
  if (!anchors.length || !parent.anchors.length) return;
  const ca = anchors.reduce((a, b) => (b.ly < a.ly ? b : a));               // 道具顶端=最高铆钉，贴杆身
  let pa = parent.anchors[0], best = Infinity;
  for (const a of parent.anchors) {                                         // 父铆钉=离杆根最近的锚（杆钉在哪就挂哪）
    const w = anchorWorld(parent, a);
    const d2 = (w.x - g.x1) ** 2 + (w.y - g.y1) ** 2;
    if (d2 < best) { best = d2; pa = a; }
  }
  const R2D = 180 / Math.PI;
  const rot = ((g.dir + Math.PI - Math.atan2(ca.ly, ca.lx)) * R2D + 540) % 360 - 180;
  const ax = g.x1 + Math.cos(g.dir) * g.len * .55, ay = g.y1 + Math.sin(g.dir) * g.len * .55;
  const [dx, dy] = rotatePoint(ca.lx, ca.ly, rot);
  dispatch({
    type: 'propMount', childId: sel.id, x: ax - dx, y: ay - dy, rot,
    mount: { childId: sel.id, childAnchorId: ca.id, parentId: handId, parentAnchorId: pa.id },
  });
}

export function bindPropsActions(propsBody, canvasApi) {
  const partLabel = id => getEntity(id)?.name ?? id;
  propsBody.addEventListener('click', ev => {
    const editPart = ev.target.closest('[data-part-action]');
    if (editPart) {
      const { partAction, part, step } = editPart.dataset;
      if (partAction === 'setRootPart') {
        if (dispatch({ type: partAction, partId: part })) announceSubject();
        else setEditNote('当前连接关系无法换向，请检查循环或无效接点。');
      }
      else dispatch({ type: partAction, id: part, step: Number(step) });
      return;
    }
    // PART 04 §2：色板一下 = 一次可撤销的改色（形状件自己的 fill，不碰素材原图）
    const swatch = ev.target.closest('[data-shape-color]');
    if (swatch) {
      if (!dispatch({ type: 'setPartStyle', id: state.selectedId, fill: swatch.dataset.shapeColor })) {
        setEditNote('这块颜色没涂上：请先在画布选中一块基础图形。');
      }
      return;
    }
    const start = ev.target.closest('[data-connect-start]');
    if (start) {
      setEditNote(null);
      setConnectionTool({ kind: 'connect', childId: start.dataset.connectStart });
      return;
    }
    const finish = ev.target.closest('[data-connect-finish]');
    if (finish && state.connectionTool?.kind === 'connect') {
      const { parentId, childId, parentPoint, childPoint } = state.connectionTool;
      const movable = finish.dataset.connectFinish === 'movable';
      const ok = dispatch({ type: 'connectFree', parentId, childId, parentPoint, childPoint, movable });
      setEditNote(ok ? (movable ? '已建立可动关节，零件位置保留。' : '已建立固定连接，零件位置保留。')
        : '连接未建立：请选择完整接点，并避免连接到主体或造成循环。');
      return;
    }
    if (ev.target.closest('[data-connect-cancel]')) { setConnectionTool(null); setEditNote(null); return; }
    const anchorMove = ev.target.closest('[data-anchor-move]');
    if (anchorMove) {
      setConnectionTool({ kind: 'move', partId: state.selectedId, anchorId: anchorMove.dataset.anchorMove });
      setEditNote(null);
      return;
    }
    const anchorDelete = ev.target.closest('[data-anchor-delete]');
    if (anchorDelete) {
      const id = state.selectedId;
      const anchorId = anchorDelete.dataset.anchorDelete;
      const count = state.mounts.length;
      // PART 03 §5：这颗点还挂着件 → 第一下只亮出「再点一次」，第二下才真删；空着的点照旧一下就走。
      const used = state.mounts.filter(m => (m.parentId === id && m.parentAnchorId === anchorId)
        || (m.childId === id && m.childAnchorId === anchorId)).length;
      if (used && !anchorDeleteArmed(id, anchorId)) { armAnchorDelete(id, anchorId); return; }
      if (dispatch({ type: 'removeAnchor', id, anchorId })) {
        setEditNote(state.mounts.length < count ? `连接点及使用它的 ${count - state.mounts.length} 处连接已删除，可撤销。` : '连接点已删除，可撤销。');
      } else setEditNote('这颗点是这件零件唯一的接点：先给它补一颗，或直接把整件删掉。');
      return;
    }
    const un = ev.target.closest('[data-unmount]');
    if (un) { dispatch({ type: 'unmount', childId: un.dataset.unmount }); return; }
    const del = ev.target.closest('[data-delete]');
    if (del) { dispatch({ type: 'removeEntity', id: del.dataset.delete }); return; }
    const dj = ev.target.closest('[data-del-joint]');
    if (dj) { dispatch({ type: 'deleteJoint', childId: dj.dataset.delJoint }); return; }
    const rj = ev.target.closest('[data-restore-joint]');
    if (rj) { dispatch({ type: 'restoreJoint', childId: rj.dataset.restoreJoint }); return; }
    const aa = ev.target.closest('[data-add-anchor]');
    if (aa) { canvasApi.toggleAddAnchorMode(); return; }
    const sw = ev.target.closest('[data-swap-head]');
    if (sw) { swapToHead(sw.dataset.swapHead, sw.dataset.swapSrc); return; }
    const pa = ev.target.closest('[data-prop-attach]');
    if (pa) { attachProp(pa.dataset.propAttach); return; }
    const rs = ev.target.closest('[data-rot-step]');
    if (rs) {
      const e = getEntity(rs.dataset.rotStep);
      if (e) {
        const top = rigidTop(e);                          // 融合件转不动自己：±15° 步进作用到链顶父件
        rotateAssembly(top, Math.round(top.rot + Number(rs.dataset.rotDelta)));
      }
      return;
    }
    const sc = ev.target.closest('[data-scale-step]');
    if (sc) {
      const e = getEntity(sc.dataset.scaleStep);
      if (e) {
        const k = Number(sc.dataset.scaleK);
        dispatch({ type: 'setPose', id: e.id, patch: { w: Math.max(8, Math.round(e.w * k)), h: Math.max(8, Math.round(e.h * k)) } });
      }
      return;
    }
    const rot = ev.target.closest('[data-rotate]');
    if (rot) { canvasApi.toggleRotateMode(rot.dataset.rotate); return; }
    // —— 造影台编辑态 ——
    const tab = ev.target.closest('[data-edit-mode]');
    if (tab) {
      dispatch({ type: 'setEditMode', editMode: tab.dataset.editMode });
      setEditNote(null);
      return;
    }
    const fuse = ev.target.closest('[data-joint-fuse]');
    if (fuse) {
      const m = state.mounts.find(x => x.childId === fuse.dataset.jointFuse);
      dispatch({ type: 'setJointMotion', childId: fuse.dataset.jointFuse, movable: !!(m && !m.rigid) });
      setEditNote(m && m.rigid ? '这一节已恢复可动：杆与物理一起回来' : '这一节改成固定连接：零件仍挂在父件上，只是不再自己摆');
      return;
    }
    const detach = ev.target.closest('[data-joint-detach]');
    if (detach) { dispatch({ type: 'unmount', childId: detach.dataset.jointDetach }); return; }
    const addJ = ev.target.closest('[data-joint-add]');
    if (addJ) {
      const row = addJ.closest('.edit-card');
      const pid = row?.querySelector('[data-joint-parent]')?.value;
      const pa = row?.querySelector('[data-joint-parent-anchor]')?.value;
      const ca = row?.querySelector('[data-joint-child-anchor]')?.value;
      if (!pid || !pa || !ca) { setEditNote('先挑齐父件、父件铆钉、本件铆钉三样'); return; }
      const ok = dispatch({ type: 'connectFree', childId: addJ.dataset.jointAdd, parentId: pid,
        childPoint: { anchorId: ca }, parentPoint: { anchorId: pa }, movable: true });
      setEditNote(ok ? '已按推荐接点建立可动关节，零件位置保留。' : '连接未建立，请检查接点与父子关系。');
      return;
    }
    // PART J §1/§2：三根杆是三张整卡，卡片本体也能点（点哪儿都算选中这根杆）。
    // 顺序必须是「卡里的按钮优先于卡片」：解绑/重绑那颗钮嵌在卡片里，先认卡片就会把解绑吞成一次选中。
    const unb = ev.target.closest('[data-rod-unbind]');
    if (unb) {
      const key = unb.dataset.rodUnbind;
      dispatch({ type: 'unbindRod', key });
      setRodAlert(`${ROD_SLOTS[key]?.label ?? '这根杆'}已摘下：没有自动回填，要恢复就点这张卡的「绑定这一根」再选位置，或按「推荐杆位」`);
      return;
    }
    const reb = ev.target.closest('[data-rod-rebind]');
    if (reb) {
      const key = reb.dataset.rodRebind;
      dispatch({ type: 'setRodSlot', key });
      if (state.addControlOn) dispatch({ type: 'setAddControlMode', on: false });
      setRodAlert(`请选择皮影上的连接位置：${ROD_SLOTS[key]?.label ?? '这根杆'}在等一个落点（画布上的圈，灰圈＝那件已挂了别的杆）。`);
      return;
    }
    const sug = ev.target.closest('[data-rod-suggest]');
    if (sug) {
      const rods = suggestRods(currentCharacter());
      const n = ROD_KEYS.filter(k => rods[k]).length;
      dispatch({ type: 'applyRodPlan', rods });
      setRodAlert(n ? `推荐杆位已落：${n} 根（主杆钉主体，两副杆挑离得最远的可动件末端）。只是建议：不合适就点那张卡自己选位置`
        : '这一副还没有可动的零件：先设置关节');
      return;
    }
    const addCtl = ev.target.closest('[data-add-control-toggle]');
    if (addCtl) { dispatch({ type: 'setAddControlMode', on: !state.addControlOn }); return; }
    const delCtl = ev.target.closest('[data-control-del]');
    if (delCtl) { dispatch({ type: 'removeControl', controlId: delCtl.dataset.controlDel }); return; }
    const slot = ev.target.closest('[data-rod-slot]');
    if (slot) { dispatch({ type: 'setRodSlot', key: slot.dataset.rodSlot }); return; }
  });
  propsBody.addEventListener('input', ev => {
    const a = ev.target.closest('[data-shape-alpha]');
    if (a) {
      // 拖动时先只刷读数，松手（change）才落进状态和撤销栈，免得一次拖滑杆留下几十步 undo
      const out = a.parentElement && a.parentElement.querySelector('output');
      if (out) out.textContent = `${a.value}%`;
      return;
    }
    const d = ev.target.closest('[data-depth-input]');
    if (!d) return;
    // 属性面板这一根只改选中件所属角色的那一路；底栏滑杆一动仍按「最近操作为准」整体收回
    setFromGesture(slotOf(d.dataset.depthInput), (d.valueAsNumber || 0) / 100);
    const out = d.parentElement && d.parentElement.querySelector('b');
    if (out) out.textContent = `${d.value}%`;
    renderFlowFrame();
  });
  // 卡片是 role=button 的 div：键盘按 Enter/空格也要能选中这根杆（卡里的按钮自己吃自己的键，不替它按）
  propsBody.addEventListener('keydown', ev => {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    const card = ev.target.closest?.('[data-rod-slot]');
    if (!card || ev.target !== card) return;
    ev.preventDefault();
    dispatch({ type: 'setRodSlot', key: card.dataset.rodSlot });
  });
  propsBody.addEventListener('change', ev => {
    if (ev.target.matches('[data-auto-snap]')) { dispatch({ type: 'setAutoSnap', on: ev.target.checked }); return; }
    const alpha = ev.target.closest('[data-shape-alpha]');
    if (alpha) {
      const v = alpha.valueAsNumber / 100;
      if (!dispatch({ type: 'setPartStyle', id: alpha.dataset.shapeAlpha, opacity: v })) {
        setEditNote('这块浓淡没落进角色：请先在画布选中一块基础图形。');
      }
      return;
    }
    if (ev.target.matches('[data-assembly-part-select]')) { dispatch({ type: 'select', id: ev.target.value || null }); return; }
    if (ev.target.matches('[data-connect-parent]') && state.connectionTool?.kind === 'connect') {
      setConnectionTool({ kind: 'connect', childId: state.connectionTool.childId, parentId: ev.target.value || null });
      return;
    }
    const rs = ev.target.closest('[data-role-input]');
    if (rs) {
      // 身份=画在零件上的「挂杆说明书」：物理层登台时按它选杆，不参与渲染
      dispatch({ type: 'setPose', id: rs.dataset.roleInput, patch: { role: rs.value } });
      return;
    }
    const lm = ev.target.closest('[data-limit-input]');
    if (lm) {
      const row = lm.parentElement;
      const num = edge => {
        const el = row.querySelector(`[data-edge="${edge}"]`);
        return el && el.value !== '' ? Number(el.value) : NaN;
      };
      dispatch({ type: 'setLimit', childId: lm.dataset.limitInput, lo: num('lo'), hi: num('hi') });
      return;
    }
    const input = ev.target.closest('[data-rot-input]');
    if (input) {
      const e = getEntity(input.dataset.rotInput);
      if (e) rotateAssembly(rigidTop(e), Number(input.value) || 0);
      return;
    }
    const size = ev.target.closest('[data-size-input]');
    if (size) {
      const v = Math.max(8, Number(size.value) || 8);
      dispatch({ type: 'setPose', id: size.dataset.sizeInput, patch: { [size.dataset.axis]: v } });
      return;
    }
    // —— 造影台编辑态：换转轴 / 开关可动 / 杆长存档 ——
    const pv = ev.target.closest('[data-pivot-select]');
    if (pv) {
      dispatch({ type: 'moveJoint', childId: pv.dataset.pivotSelect, anchorId: pv.value, owner: 'child' });
      setEditNote(`转轴换成本件的 ${anchorFaceName(pv.dataset.pivotSelect, pv.value)}：这一节从此绕它转`);
      return;
    }
    const ppv = ev.target.closest('[data-parent-pivot-select]');
    if (ppv) {
      dispatch({ type: 'moveJoint', childId: ppv.dataset.parentPivotSelect, anchorId: ppv.value, owner: 'parent' });
      const m = state.mounts.find(x => x.childId === ppv.dataset.parentPivotSelect);
      setEditNote(`焊接点挪到 ${partLabel(m?.parentId)} 的 ${anchorFaceName(ppv.dataset.parentPivotSelect, ppv.value)}`);
      return;
    }
    const jm = ev.target.closest('[data-joint-motion]');
    if (jm) {
      dispatch({ type: 'setJointMotion', childId: jm.dataset.jointMotion, movable: jm.checked });
      setEditNote(jm.checked ? '这一节恢复可动：杆与物理一起回来' : '这一节改成固定连接：零件仍挂着，只是不再自己摆');
      return;
    }
    const rl = ev.target.closest('[data-rod-length]');
    if (rl) {
      const key = rl.dataset.rodLength;
      const b = state.rods[key];
      if (!b) { setRodAlert('这一根还没有落点：先在画布上点一个连接位置'); renderFlowFrame(); return; }
      const v = Number(rl.value);
      dispatch({ type: 'bindRod', key, partId: b.partId, controlId: b.controlId, lx: b.local.lx, ly: b.local.ly, length: Number.isFinite(v) && v > 0 ? v : null });
      setRodAlert(Number.isFinite(v) && v > 0 ? `${ROD_SLOTS[key].label}杆长记为 ${v} 像素：演影时这根杆锁在这个长度，只改角度不伸缩` : `${ROD_SLOTS[key].label}杆长回到静置长度`);
      return;
    }
  });
}

// —— PART 04 §3「我的素材」：传进来的图先存住（母本进 IndexedDB、索引进本地），再从卡片取用 ——
// 旧做法是「上传＝直接落画布」：换一副影人这张图就再也找不回来，也没有格式与大小这道关。
// 零件的 src 里仍然自带一份图（删素材不会弄坏已保存的影人），material 号只用来如实回答「谁用过它」。
let matSayTimer = 0;
let matArmTimer = 0;

function matSay(msg, bad) {
  const note = document.getElementById('mat-note');
  if (!note) return;
  note.textContent = msg;
  note.className = 'mat-note' + (bad ? ' bad' : '');
  note.hidden = !msg;
  clearTimeout(matSayTimer);
  if (msg) matSayTimer = setTimeout(() => { note.hidden = true; }, 9000);
}

export function bindCustomUpload(btn, input) {
  btn.onclick = () => input.click();
  input.onchange = async () => {
    const files = [...input.files];
    input.value = '';
    for (const file of files) await uploadMaterial(file);
  };
  const grid = document.getElementById('mat-grid');
  grid?.addEventListener('click', ev => {
    const add = ev.target.closest('[data-mat-add]');
    const subject = ev.target.closest('[data-mat-subject]');
    const rename = ev.target.closest('[data-mat-rename]');
    const del = ev.target.closest('[data-mat-del]');
    if (add) return addMaterialPart(add.dataset.matAdd, false);
    if (subject) return addMaterialPart(subject.dataset.matSubject, true);
    if (rename) return renameMaterialCard(rename.dataset.matRename);
    if (del) return deleteMaterialCard(del);
  });
}

async function uploadMaterial(file) {
  matSay(`正在读「${materialName(file)}」…`);
  const r = await addMaterial(file);
  if (!r.ok) { matSay(r.error, true); return; }
  renderMaterials();
  matSay(`「${r.rec.name}」已存进这台浏览器（${materialSizeText(r.rec)}）：点「上台」就能用，以后随时再取。`);
}

async function addMaterialPart(id, asSubject) {
  const rec = listMaterials().find(m => m.id === id);
  if (!rec) { matSay('这张素材已经不在了：请重新上传', true); return; }
  const dataUrl = await getMaterialData(id);
  if (!dataUrl) { matSay(`「${rec.name}」的图在这台浏览器里丢了：请重新上传一次`, true); renderMaterials(); return; }
  const root = getEntity(state.rootId);
  const { x, y } = dropPoint({ w: rec.w }, root);
  const entity = entityFromMaterial(rec, dataUrl, x, y);
  dispatch({ type: 'addEntity', entity, asRoot: asSubject || !state.rootId });
  const becameRoot = asSubject && state.rootId === entity.id;
  if (asSubject && !becameRoot) matSay(`「${rec.name}」没能当主体：现在的连接关系转不过来。已先放上台面`, true);
  if (!asSubject || becameRoot) {
    dispatch({ type: 'setEditMode', editMode: 'parts' });
    setLibraryMode('parts');
    if (becameRoot) announceSubject();
  }
  bumpUsage(id);
  renderMaterials();
  if (asSubject && !becameRoot) return;
  matSay(`「${rec.name}」已放上造影台${becameRoot ? '当主体，主杆落在件心' : ''}。`);
}

// 改名是就地编辑：把那一行字换成输入框，回车或点别处就落库，不弹窗
function renameMaterialCard(id) {
  const card = document.querySelector(`#mat-grid [data-mat-id="${id}"]`);
  const label = card?.querySelector('.mat-name');
  if (!label) return;
  const rec = listMaterials().find(m => m.id === id);
  const input = document.createElement('input');
  input.className = 'char-name';
  input.value = rec?.name || '';
  input.maxLength = 24;
  input.setAttribute('aria-label', '素材名');
  label.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const commit = () => {
    if (done) return;
    done = true;
    const r = renameMaterial(id, input.value);
    if (!r.ok) matSay(r.error, true);
    else matSay(`素材已改名为「${r.rec.name}」。`);
    renderMaterials();
  };
  input.addEventListener('blur', commit);
  input.addEventListener('keydown', ev => {
    if (ev.key === 'Enter') { ev.preventDefault(); commit(); }
    if (ev.key === 'Escape') { done = true; renderMaterials(); }
  });
}

// 删除走「再点一次才真删」这道闸（和删影人、删演出同一套手感），删前把引用情况说清楚
async function deleteMaterialCard(btn) {
  const id = btn.dataset.matDel;
  if (btn.dataset.armed !== '1') {
    for (const other of document.querySelectorAll('#mat-grid [data-mat-del]')) {
      other.dataset.armed = '';
      other.textContent = '删';
    }
    btn.dataset.armed = '1';
    btn.textContent = '确认删？';
    const users = materialReferrers(id);
    btn.title = users.length
      ? `再点一次真的删掉这张素材：${users.join('、')}里的零件自带那份图，不会因此坏掉`
      : '再点一次真的从这台浏览器删掉这张素材（3 秒内不点就自己收回）';
    clearTimeout(matArmTimer);
    matArmTimer = setTimeout(renderMaterials, 3000);
    return;
  }
  clearTimeout(matArmTimer);
  const rec = listMaterials().find(m => m.id === id);
  const r = await removeMaterial(id);
  renderMaterials();
  if (!r.ok) { matSay(r.error, true); return; }
  const users = materialReferrers(id);
  matSay(`已删掉素材「${rec?.name || id}」。${users.length ? `用过的地方（${users.join('、')}）自带这份图，画面不受影响。` : ''}`);
}

