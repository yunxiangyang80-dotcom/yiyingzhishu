// UI 入口：初始化渲染器、绑定事件、订阅状态、首帧渲染 + 模式切换/操纵杆/跟手度控件/皮影成品选角
import { subscribe, state, dispatch, enterStageMode, exitStageMode, assemblyIssues, currentCharacter } from './store.js';
import { inspectAssembly } from './assembly-structure.js';
import { initRenderer, renderAll, setLibraryMode, setEditNote } from './render.js';
import { bindCanvasEvents, bindLibraryDrag, bindCanvasDrop, bindPropsActions, bindCustomUpload } from './events.js';
import { bindTimelineControls, refreshRecordGate, setRodsEnabled, isRodsEnabled } from './timeline.js';
import * as tl from './timeline.js';
import { exportVideo, saveBlob } from './recorder.js';
import { enterStage, exitStage, setRodFollow, stageActors, stagedActors, toggleFlip, positionStageActors } from './physics.js';
import { setFromSlider as setDepthSlider } from './depth.js';
import * as archive from './archive.js';
import * as vault from './vault.js';
import * as workcard from './card.js';
import { bindGesture, releaseHands, __dockRestore, toggleCamera, cameraOn, handModeWasChosen, setHandMode, syncCamFloat } from './gesture.js';
import { bindHudToggle } from './hud.js';
import { bindXRegion } from './xregion.js';
import { bindControls as bindSfxControls } from './sfx.js';
import { playCurtain, ensureCurtain } from './curtain.js';
import { syncStageView } from './stageView.js';
// PART 04 §5a：面板里那枚「拉一次幕」连同 onScenePull/sceneChange 一起下屏——幕布仍按登台/回组装自动合开。
import { initScene, renderScenePanel, bindScenePanel, sceneHitAt, setSceneEditing, snapshotScene, applyScene } from './scene.js';
import { setLampFX } from './lamp.js';
import { maybeShowStageGuide } from './guide.js';
import { BRAND_PRESETS, HUMAN_PRESETS, createBrandPreset, createHumanPreset } from './parts-catalog.js';

initRenderer();
subscribe(renderAll);
initScene();                 // PART K §5：布景三层（底色／后景／前景）建好并接上重绘
bindScenePanel(document.getElementById('scene-panel'));
const svg = document.getElementById('canvas');
const canvasApi = bindCanvasEvents(svg);
const cursorTones = ['red', 'yellow', 'green'];
let cursorToneIndex = 0;
svg.addEventListener('pointerdown', event => {
  if (event.pointerType !== 'mouse' || event.button !== 0 || state.mode !== 'assemble'
    || document.body.classList.contains('capture-open')) return;
  cursorToneIndex = (cursorToneIndex + 1) % cursorTones.length;
  svg.dataset.cursorTone = cursorTones[cursorToneIndex];
}, { passive: true });
const desk = svg.closest('#stage');
const hideDeskLight = () => desk.removeAttribute('data-desk-light');
svg.addEventListener('pointermove', event => {
  if (event.pointerType !== 'mouse' || state.mode !== 'assemble'
    || document.body.classList.contains('capture-open')) return;
  const box = desk.getBoundingClientRect();
  const x = event.clientX - box.left;
  const y = event.clientY - box.top;
  if (x < 0 || y < 0 || x > box.width || y > box.height) {
    hideDeskLight();
    return;
  }
  desk.style.setProperty('--desk-light-x', `${x}px`);
  desk.style.setProperty('--desk-light-y', `${y}px`);
  desk.setAttribute('data-desk-light', '');
}, { passive: true });
svg.addEventListener('pointerleave', hideDeskLight);
svg.addEventListener('pointercancel', hideDeskLight);
bindCanvasDrop(svg);
bindLibraryDrag(document.getElementById('lib-list'));
bindPropsActions(document.getElementById('props-body'), canvasApi);
bindCustomUpload(document.getElementById('custom-file-btn'), document.getElementById('custom-file'));
bindTimelineControls();
bindGesture();
bindHudToggle(svg);
bindXRegion();            // PART 03 §5：跨区域杆线层（画在 body 上的全屏 canvas，不进录制）
bindSfxControls(
  document.getElementById('ctrl-sfx'),
  document.getElementById('ctrl-sfxvol'),
  document.getElementById('sfxvol-out'),
);

// —— 登台 / 组装：模式按钮只改 mode，物理层进出各清一次现场 ——
const modeBtn = document.getElementById('mode-toggle');

// —— 模块2：演影阶段的分区操作台。控件整批搬进四块外围，回组装台原样放回 ——
// PART B §2/§6/§9：摄像头那三件（开关钮／开合状态／异常提示）搬到左上「摄像头控制」，
//   长读数（GPU·每帧·逐指绑定）搬到「设置 › 高级调试」——中央数字操纵台只剩标题与骨架（§4）。
//   搬的是入口，不是能力：id 不变，gesture.js 的 dock()/readout() 照旧写同一批节点。
const deckSpec = [
  ['mode-controls', 'deck-left'],
  ['tl-controls', 'deck-right'],
  ['cam-view', 'deck-hand'],
  ['hand-mode-toggle', 'deck-mode-slot'],
  ['cam-dock-start', 'deck-cam-btn'],
  ['cam-state', 'deck-cam-state'],
  ['cam-note', 'deck-cam-note'],
  ['cam-readout', 'deck-debug-slot'],
  // PART J §4 曾把这枚唯一按钮在登台时搬到右下「演出控制」当「返回造影」。
  // PART 04 §5c：演出控制只管录制与表演，切换阶段的动作不该混进去——搬移动作取消，按钮从此只待在造影台素材栏底。
  //   回造影台的出口改成顶栏阶段导航「造影」（phaseMakeBtn 走的就是同一个 exitStageFlow()，还顺带收掉留影页，一条码路不多做）。
];
const deckHome = new Map();
let deckOn = null;

// —— 模块4：折叠浮层（参数 / 灯影）。默认收起，展开时把面板贴到触发按钮正上方。
//     面板是 body 上的 fixed 层：不进气泡栅格，所以展开/收起都不会改动影窗或操作台任何一块的矩形。
// PART K §2：「换幕」这枚已有按钮改成开面板（幕布／布景道具两档），不新增常驻按钮。
const popPairs = [['settings-open', 'settings-panel'], ['lamp-open', 'lamp-panel'], ['deck-curtain', 'scene-panel'], ['brand-open', 'brand-panel']];
const popOpen = new Map();

function popAnchor(btn, panel) {
  const r = btn.getBoundingClientRect();
  const w = panel.offsetWidth, h = panel.offsetHeight;
  const left = Math.max(8, Math.min(innerWidth - w - 8, r.right - w));
  const below = r.bottom + 9;
  const top = r.top - h - 9 >= 8 ? r.top - h - 9 : (below + h <= innerHeight - 8 ? below : Math.max(8, innerHeight - h - 8));
  panel.style.left = `${Math.round(left)}px`;
  panel.style.top = `${Math.round(top)}px`;
}

function popSet(btnId, open) {
  const pair = popPairs.find(p => p[0] === btnId);
  if (!pair) return;
  const btn = document.getElementById(pair[0]), panel = document.getElementById(pair[1]);
  if (!btn || !panel) return;
  panel.classList.toggle('is-open', !!open);
  btn.setAttribute('aria-pressed', String(!!open));
  btn.classList.toggle('active', !!open);
  popOpen.set(pair[1], !!open);
  if (btnId === 'deck-curtain') {
    btn.setAttribute('aria-expanded', String(!!open));
    setSceneEditing(!!open && state.mode === 'stage');   // §6：面板开着才摆布景，关上就收起选框继续演
    if (open) renderScenePanel();
  }
  if (open) popAnchor(btn, panel);
}

function popCloseAll() { for (const [btnId] of popPairs) popSet(btnId, false); }

for (const [btnId, panelId] of popPairs) {
  const btn = document.getElementById(btnId), panel = document.getElementById(panelId);
  if (!btn || !panel) continue;
  btn.onclick = () => popSet(btnId, !popOpen.get(panelId));
}
// 点浮层外面就收起来：它只是借一块地方，不该挡着演皮影。
// PART 04 §3：布景面板以前整块免疫「点外面」——因为摆布景要在台面上拖动，点一下就关等于不让人摆。
//   现在改成窄口径：那一抓正落在某件布景上（＝正在摆）就不关，点别处（空白台面、别的栏、页面任意处）一律关。
//   外加面板标题行一枚明确的「关闭」，Esc 本来就走 popCloseAll。关面板只收选框，台上道具一件不动。
const scenePanelEl = document.getElementById('scene-panel');
const sceneCloseBtn = document.getElementById('scene-close');
if (sceneCloseBtn) sceneCloseBtn.onclick = () => popSet('deck-curtain', false);
const popAutoClose = [['settings-open', 'settings-panel'], ['lamp-open', 'lamp-panel'], ['brand-open', 'brand-panel']];
document.addEventListener('pointerdown', ev => {
  if (scenePanelEl && scenePanelEl.classList.contains('is-open') && !scenePanelEl.contains(ev.target)) {
    const cb = document.getElementById('deck-curtain');
    const grabbingProp = !!ev.target.closest?.('#canvas') && !!sceneHitAt(ev.clientX, ev.clientY);
    const onTrigger = cb && (cb === ev.target || cb.contains(ev.target));
    if (!grabbingProp && !onTrigger) popSet('deck-curtain', false);
  }
  for (const [btnId, panelId] of popAutoClose) {
    const btn = document.getElementById(btnId), panel = document.getElementById(panelId);
    if (!panel || !panel.classList.contains('is-open')) continue;
    if (panel.contains(ev.target)) continue;
    if (btn && (btn === ev.target || btn.contains(ev.target))) continue;
    popSet(btnId, false);
  }
}, true);
window.addEventListener('resize', popCloseAll);
window.addEventListener('resize', () => syncStageView(document.body.classList.contains('deck-on')));
window.addEventListener('keydown', ev => { if (ev.key === 'Escape') popCloseAll(); });

// PART K §6：一开始录制就自动收起布景面板（＝退出布景编辑），选框当场消失，正式表演只剩皮影与布景。
// 认 #tl-record 上的 data-recording 标记：那是 timeline.js 每刷一次录制态就写的现成读数，不再加一道钩子。
{
  const rec = document.getElementById('tl-record');
  if (rec && window.MutationObserver) new MutationObserver(() => {
    if (rec.dataset.recording === 'true') popSet('deck-curtain', false);
  }).observe(rec, { attributes: true, attributeFilter: ['data-recording'] });
}

function applyDeckLayout(on) {
  on = !!on;
  if (on === deckOn) return;
  deckOn = on;
  const cv = document.getElementById('cam-view');
  const camCollapsed = !!cv && cv.classList.contains('collapsed');
  document.body.classList.toggle('deck-on', on);
  // 回组装时按登记的倒序放回：坞标题栏里那三件是相邻的兄弟，正序放回去会让后面的 insertBefore 锚点还没回家，
  // 结果被 append 到末尾、标题栏顺序错乱。
  const spec = on ? deckSpec : [...deckSpec].reverse();
  for (const [id, zoneId] of spec) {
    const node = document.getElementById(id);
    const zone = document.getElementById(zoneId);
    if (!node || !zone) continue;
    if (on) {
      if (!deckHome.has(id)) deckHome.set(id, { parent: node.parentNode, next: node.nextSibling });
      if (id === 'cam-view') { node.style.left = node.style.top = node.style.right = node.style.bottom = ''; }
      zone.appendChild(node);
    } else {
      const home = deckHome.get(id);
      if (home && home.parent && node.parentNode !== home.parent) {
        home.parent.insertBefore(node, home.next && home.next.parentNode === home.parent ? home.next : null);
      }
    }
  }
  // 手部区要看得见画面，走坞自己的展开码路（不另写一套 collapsed 状态）；回组装台再还原成进台前的档位
  const tog = document.getElementById('cam-view-toggle');
  if (cv && tog && cv.classList.contains('collapsed') === camCollapsed) {
    if (on && camCollapsed) tog.click();
    if (!on && !camCollapsed) tog.click();
  }
  // §5：这台电脑没自己选过显示模式时，中央操纵区一登台就是数字骨架（不是大范围实拍画面）。
  //     persist=false：这是呈现默认值，不替用户写偏好；他一按分段器就交还给 localStorage 说话。
  if (on && !handModeWasChosen()) setHandMode('digital', false);
  if (!on) __dockRestore();
  popCloseAll();                     // 控件刚被整批搬过家，锚在旧位置的浮层一律先收起来
  syncCamFloat();                    // §5 那块独立实时窗只在演影操作台里存在：进出台由这里同一处交还
  // PART 01 §4：影窗视野跟着演影档的卡片比例走——登台撑开、回组装收回，布局刚挪完先量一次，
  // 再等一帧（浮层收起、坞展开会二次改尺寸）补量一次。
  syncStageView(on);
  requestAnimationFrame(() => syncStageView(!!deckOn));
}

function applyModeUi() {
  const staged = state.mode === 'stage';
  applyDeckLayout(staged);
  modeBtn.textContent = staged ? '返回组装' : '登台表演';
  modeBtn.classList.toggle('stage-on', staged);
  modeBtn.title = staged
    ? '组装体已在登台前冻结，返回后原样交还'
    : '进入登台模式：拖操纵杆演皮影，结构编辑锁定';
  document.getElementById('lib-list').classList.toggle('stage-locked', staged);
  for (const button of libraryTools) button.disabled = staged;
  for (const list of document.querySelectorAll('.preset-grid')) for (const button of list.children) button.disabled = staged;
  refreshRecordGate();
  renderCharList();
  syncPhase();
}

// —— #23 表演语法：翻面按钮 + 一键换人 ——
const flipBtn = document.getElementById('ctrl-flip');
const centerStageBtn = document.getElementById('stage-center');
const swapBtn = document.getElementById('char-swap');
// §4 左栏四枚主按钮之一 → PART K §2：这枚改成打开「幕布 · 布景」面板（开合由 popSet 统一管）。
//   PART 04 §5a：面板里那枚「拉一次幕」连同 curtain.js 的 sceneChange() 一起下屏——幕布只在登台/回组装时合开一次。
const curtainBtn = document.getElementById('deck-curtain');
const curtainTitle = () => state.mode === 'stage'
  ? '幕布与布景：换幕布底色、摆布景道具（皮影姿态与已录键帧原样保留）'
  : '登台后可摆布景';
curtainBtn.disabled = state.mode !== 'stage';
curtainBtn.title = curtainTitle();

flipBtn.onclick = () => {
  if (state.mode === 'stage') toggleFlip(null);   // 与 F 键同一条口：最近操作的那一副
};

centerStageBtn.onclick = () => {
  if (state.mode !== 'stage' || tl.isPlaying()) return;
  releaseHands();
  canvasApi.releaseStageTouches();
  positionStageActors({ reset: true });
  renderAll();
};

swapBtn.onclick = () => {
  const items = archive.listCharacters();
  if (state.mode !== 'stage' || !items.length) return;
  const idx = items.findIndex(c => c.name === roster[0]);
  roster = [items[(idx + 1) % items.length].name, ...roster.slice(1)].slice(0, 2);
  releaseHands();                                 // 手势两只手先从旧皮影上松开（applyRoster 内再退鼠标触点）
  applyRoster();
};

// —— 皮影成品：组装台按名字保存，登台从成品里挑 1–2 副上台（各自独立三根杆）——
const nameInput = document.getElementById('char-name');
nameInput.value = state.characterName;   // 出厂默认那副的名字直接写在框里，别让人对着空「角色名」猜台上是谁
const saveBtn = document.getElementById('char-save-btn');
const charList = document.getElementById('char-list');
const charHint = document.getElementById('char-hint');
const presetList = document.getElementById('brand-presets');
const partFilter = document.getElementById('brand-part-filter');
const typeFilter = document.getElementById('brand-type-filter');
const libraryModes = [...document.querySelectorAll('[data-library-mode]')];
const startBlank = document.getElementById('library-start-blank');
const libraryTools = [...libraryModes, startBlank, partFilter, typeFilter, document.getElementById('custom-file-btn')];
for (const button of libraryModes) button.onclick = () => setLibraryMode(button.dataset.libraryMode);
startBlank.onclick = () => {
  guardUnsaved('空白台面', () => {
    if (dispatch({ type: 'startBlank' })) setEditNote('先从素材库选一个主体。可撤销以回到上一副。');
  });
};
subscribe((s, action) => {
  if (['startBlank', 'loadCharacter', 'undo', 'redo'].includes(action.type)) nameInput.value = s.characterName;
});
partFilter.onchange = renderAll;
typeFilter.onchange = renderAll;
for (const { id, name, thumbnail } of BRAND_PRESETS) {
  partFilter.add(new Option(name, id));
  const button = document.createElement('button');
  button.className = 'tl-btn brand-preset';
  button.type = 'button';
  const image = document.createElement('img');
  image.className = 'preset-thumb';
  image.src = thumbnail;
  image.alt = '';
  image.draggable = false;
  const label = document.createElement('span');
  label.textContent = name;
  button.append(image, label);
  button.title = '放到造影台继续拼装，Ctrl+Z 可撤销';
  button.dataset.brandPreset = id;
  button.onclick = () => {
    if (state.mode === 'stage') return;
    guardUnsaved(`「${name}」`, () => {
      const model = createBrandPreset(id);
      dispatch({ type: 'loadCharacter', character: model });
      dispatch({ type: 'setEditMode', editMode: 'parts' });
      nameInput.value = model.name;
    });
  };
  presetList.append(button);
}

// —— PART 02 §1/§3：人形皮影档 ——
// 六款人形全部来自用户给的分件包（human-catalog.js），件、关节、三杆都是数据，没有一行专属动画；
// 取用路径与山海精怪一字不差：建一份通用角色实例 → loadCharacter → 继续拼装／改关节／接杆。
const humanList = document.getElementById('human-presets');
const mineList = document.getElementById('mine-presets');
const mineEmpty = document.getElementById('mine-empty');
for (const { id, name, thumbnail } of HUMAN_PRESETS) {
  partFilter.add(new Option(name, id));
  const button = document.createElement('button');
  button.className = 'tl-btn brand-preset';
  button.type = 'button';
  const image = document.createElement('img');
  image.className = 'preset-thumb';
  image.src = thumbnail;
  image.alt = '';
  image.draggable = false;
  const label = document.createElement('span');
  label.textContent = name;
  button.append(image, label);
  button.title = `放到造影台继续拼装：${name}是分件做成的人，零件可拆可换；Ctrl+Z 可撤销`;
  button.dataset.humanPreset = id;
  button.onclick = () => {
    if (state.mode === 'stage') return;
    guardUnsaved(`「${name}」`, () => {
      const model = createHumanPreset(id);
      if (!model) { charSay('这副人形皮影读不出来：分件图可能不在位'); return; }
      dispatch({ type: 'loadCharacter', character: model });
      dispatch({ type: 'setEditMode', editMode: 'parts' });
      nameInput.value = model.name;
    });
  };
  humanList.append(button);
}
// 旧戏曲散件（旦角袍身／头茬／手臂、生角官袍、折扇）不再是公开影人，但件本身仍在零件池里能取。
partFilter.add(new Option('旧戏曲散件', 'legacy'));
// 「我的影人」这一档＝你在造影台保存的成品，点一下回造影台继续改（登台仍走右上那一栏）
function renderMineTier() {
  if (!mineList) return;
  const items = archive.listCharacters();
  mineList.replaceChildren(...items.map(c => {
    const button = document.createElement('button');
    button.className = 'tl-btn brand-preset';
    button.type = 'button';
    button.disabled = state.mode === 'stage';
    const thumb = c.thumbnail
      ? Object.assign(document.createElement('img'), { className: 'preset-thumb', src: c.thumbnail, alt: '', draggable: false })
      : Object.assign(document.createElement('span'), { className: 'preset-letter', textContent: String(c.name).slice(0, 1) });
    const label = document.createElement('span');
    label.textContent = c.name;
    button.append(thumb, label);
    button.title = `把「${c.name}」放回造影台继续改（${c.pieces} 件）`;
    button.dataset.minePreset = c.id || c.name;
    button.onclick = () => {
      if (state.mode === 'stage') return;
      guardUnsaved(`「${c.name}」`, () => {
        const model = archive.getCharacterModel(c.id || c.name);
        if (!model) { charSay('这份成品读不出来：可能已被删掉'); return; }
        dispatch({ type: 'loadCharacter', character: model, name: model.name });
        dispatch({ type: 'setEditMode', editMode: 'parts' });
        nameInput.value = model.name;
      });
    };
    return button;
  }));
  if (mineEmpty) mineEmpty.hidden = items.length > 0;
}

let roster = [];                  // 台上角色名，同一成品的两个独立实例可占两格。
let rosterSel = null;
let rosterNotice = '';
let stagedAssembly = null;        // 从造影登台的实际版本，独立于影人库的写入结果。
let appliedRoster = [];

// 成品区那句提示有两个身份：平时念「这儿能干什么」，刚做过一件事就改成回执。
// 清单每帧都在重画，回执必须先记在这儿才不会被下一次渲染抹掉（模块6 改名/复制的回执就是这么丢的）。
let charMsg = '';
let charMsgMode = '';
let charMsgTimer = 0;
function charSay(msg) {
  charMsg = msg;
  charMsgMode = state.mode;             // 换到另一个档（组装↔登台）就把回执让位给那一档的口径
  clearTimeout(charMsgTimer);
  charMsgTimer = setTimeout(() => { charMsg = ''; renderCharList(); }, 6000);
  renderCharList();
}
let assemblyBaseline = null;      // 进登台那一刻的组装体：换回「台上是组装体」时的还原点

// 给状态条念清楚台上到底几副谁：同名合并成「武·2」，不同名照旧并列
function rosterLabel() {
  const tally = new Map();
  for (const n of roster) tally.set(n, (tally.get(n) || 0) + 1);
  return [...tally].map(([n, k]) => (k > 1 ? `${n}×${k}` : n)).join('、');
}

// 换角 = 重建画面上的零件清单 + 重建物理结构。写 state 不走 dispatch：
// 登台本就锁结构编辑，而且这一步不该进撤销栈（撤销管的是组装台的手活）。
function applyRoster({ playback = false } = {}) {
  if (state.mode !== 'stage') return false;
  const picked = roster.length ? archive.planStaged(roster, playback ? null : stagedAssembly) : null;
  if (roster.length && !playback && picked?.descriptors.length !== roster.length) {
    roster = [...appliedRoster];
    charSay('这副影人读不出来，请重新选择。');
    return false;
  }
  const invalid = picked?.descriptors.find(actor => {
    const issues = inspectAssembly(actor.entities, actor.mounts);
    return issues.invalid.length || issues.cycles.length;
  });
  if (invalid) {
    roster = [...appliedRoster];
    charSay(`「${invalid.name}」有循环或无效连接，请回造影台检查。`);
    return false;
  }
  releaseHands();
  canvasApi.releaseStageTouches();                 // 换人先松手，绝不留着一个抓在别人杆上的触点
  if (picked) {
    state.entities = picked.entities;
    state.mounts = picked.mounts;
    stageActors(picked.descriptors);
  } else if (playback) {
    if (assemblyBaseline) {
      state.entities = structuredClone(assemblyBaseline.entities);
      state.mounts = structuredClone(assemblyBaseline.mounts);
    }
    enterStage();
  } else {
    state.entities = [];
    state.mounts = [];
    exitStage();
  }
  if (!playback) positionStageActors();
  if (roster.length) rosterSel = roster[roster.length - 1]; else if (rosterSel && !roster.includes(rosterSel)) rosterSel = null;
  appliedRoster = [...roster];
  rosterNotice = '';
  renderAll();
  renderCharList();
  return true;
}

// PART 05 §2：影人卡封面。库里没有就先按这份 v2 数据现画一张存进去，之后直接读库；
// 画不出来（角色读不回）就把这张封面画成斜纹空壳并说明白，不拿一张假图糊上去。
const thumbBusy = new Set();
async function fillCharThumb(imgEl, name) {
  if (!imgEl) return;
  const model = archive.getCharacterModel(name);
  if (!model) { imgEl.classList.add('lost'); imgEl.alt = '这份成品读不出来'; return; }
  const key = `thumb:${model.id || model.name}`;
  const cached = await vault.getAsset(key);
  if (cached) { if (imgEl.isConnected) { imgEl.src = cached; imgEl.classList.remove('lost'); } return; }
  if (thumbBusy.has(key)) return;
  thumbBusy.add(key);
  try {
    const data = await workcard.thumbFor(model);
    if (!imgEl.isConnected) return;
    if (data) { imgEl.src = data; imgEl.classList.remove('lost'); }
    else { imgEl.classList.add('lost'); imgEl.alt = '封面没能画出来'; }
  } finally { thumbBusy.delete(key); }
}

// PART 05 §2：影人卡「更多」的展开状态。清单会被回执定时器整块重建，所以开合记在这里而不是只记在 class 上。
let charMoreOpen = null;

// 同名覆盖保存后，那张按角色编号存的封面已经过时：先作废再按新的零件摆位重画一张存回去
async function refreshCharThumb(name) {
  const model = archive.getCharacterModel(name);
  if (!model) return;
  await workcard.dropThumb(model);
  await workcard.thumbFor(model);
  renderCharList();
}

function renderCharList() {
  const staged = state.mode === 'stage';
  const items = archive.listCharacters();
  const acts = staged ? stagedActors() : [];
  // 回执只属于说它那一刻所在的档位：换过档（组装↔登台）就交还提示位，别把「已保存」挂到下一段流程里
  if (charMsg && charMsgMode !== state.mode) { charMsg = ''; clearTimeout(charMsgTimer); }
  const msg = charMsg;
  charHint.textContent = msg || (staged
    ? `台上 ${acts.length}/2 副：${rosterLabel() || (acts.length > 1
      ? `当前组装体拆成 ${acts.length} 副（${acts.map(a => a.name).join('、')}）：各自一根撑，掌心各拖各的`
      : (acts[0]?.name || '空台'))}`
    : '保存当前组装体为成品，登台时可挑 1–2 副上台（同一个成品也能上两副，各自独立操纵）');
  const emptyEl = document.getElementById('char-empty');
  if (emptyEl) emptyEl.hidden = items.length > 0;
  charList.replaceChildren(...items.map(c => {
    const count = roster.filter(x => x === c.name).length;
    const on = count > 0;
    const full = acts.length >= 2;
    const row = document.createElement('div');
    row.className = 'char-item ws-card' + (on ? ' on' : '');
    row.dataset.charName = c.name;
    // 封面：按角色编号存一份缩略图（旧成品第一次进影坊时现画一张，之后直接读库）
    const thumb = document.createElement('img');
    thumb.className = 'ws-thumb';
    thumb.alt = '';
    thumb.dataset.charThumb = c.name;
    fillCharThumb(thumb, c.name);
    const head = document.createElement('div');
    head.className = 'ws-card-head';
    const label = document.createElement('span');
    label.textContent = c.name;
    const meta = document.createElement('i');
    meta.textContent = `${c.pieces}件${count > 1 ? ` · 台上${count}副` : ''}`;
    head.append(label, meta);
    const info = document.createElement('p');
    info.className = 'ws-meta';
    info.textContent = `${c.joints || 0} 个可动关节 · ${c.controls || 0} 枚操纵点${c.savedAt ? ` · ${new Date(c.savedAt).toLocaleDateString('zh-CN')} 存下` : ''}`;
    const actsBox = document.createElement('div');
    actsBox.className = 'ws-acts';
    const pick = document.createElement('button');
    pick.className = 'char-btn' + (on ? ' on' : '');
    pick.dataset.charPick = c.name;
    pick.textContent = staged ? (on ? '换下' : '上台') : '再次登台';
    pick.disabled = false;
    pick.title = !staged
      ? `带着「${c.name}」去演影：切到演影档并把这一副请上台（台上最多两副）`
      : (on ? '把这副成品最后一次登台的实例换下台' : '把这一副请上台（独立三根操纵杆）');
    const edit = document.createElement('button');
    edit.className = 'char-btn';
    edit.dataset.charEdit = c.name;
    edit.textContent = '继续编辑';
    edit.title = staged ? '登台表演中：返回组装后可改' : '把这份成品的零件、关节、操纵点、三杆绑定整个取回组装台继续改（Ctrl+Z 可退回来）';
    edit.disabled = staged;
    const gen = document.createElement('button');
    gen.className = 'char-btn';
    gen.dataset.charCard = c.name;
    gen.textContent = '生成作品卡';
    gen.title = '用这一副保存下来的真实创作画一张竖版作品卡（1080×1440），可下载、可存进「我的影笺」';
    // 低频动作收进「更多」：台上还要用的（再加一副）与改名/复制/删除
    const more = document.createElement('span');
    more.className = 'ws-more' + (charMoreOpen === c.name ? ' open' : '');   // 回执到点会重建清单：展开状态记在变量里，别一刷新就自己收起
    const moreBtn = document.createElement('button');
    moreBtn.className = 'char-btn';
    moreBtn.dataset.charMore = c.name;
    moreBtn.textContent = '更多';
    moreBtn.title = '复制一份 / 改名 / 删除：这一张卡不常按的动作收在这里';
    const pop = document.createElement('div');
    pop.className = 'ws-more-pop';
    const dup = document.createElement('button');
    dup.className = 'char-btn';
    dup.dataset.charDup = c.name;
    dup.textContent = '再加一副';
    dup.hidden = !on;
    dup.disabled = !staged || full;
    dup.title = full ? '台上已有两副：先「换下」一个再加' : '同一个成品再上一副：站右半台，杆号带 #2，和第一副各演各的';
    const copy = document.createElement('button');
    copy.className = 'char-btn';
    copy.dataset.charCopy = c.name;
    copy.textContent = '复制成一份新的';
    copy.title = '复制成独立的一份（另起角色编号）：改副本不动原件';
    const rename = document.createElement('button');
    rename.className = 'char-btn';
    rename.dataset.charRename = c.name;
    rename.textContent = '改名';
    rename.title = staged ? '登台表演中：返回组装后可改名' : '就地改个名字：还是同一个角色，不是新造一份';
    rename.disabled = staged;
    const del = document.createElement('button');
    del.className = 'char-btn';
    del.dataset.charDel = c.name;
    const delArmed = armedFor('char') === c.name;
    del.textContent = delArmed ? '确认删？' : '删除';
    del.title = delArmed ? '再点一次真的删掉这台浏览器里的这份成品（3 秒内不点就自己收回）' : '删除这个成品：会先问第二次';
    pop.append(dup, copy, rename, del);
    more.append(moreBtn, pop);
    actsBox.append(pick, edit, gen, more);
    row.append(thumb, head, info, actsBox);
    return row;
  }));
  saveBtn.disabled = staged;
  nameInput.disabled = staged;
  saveBtn.title = staged ? '登台表演中：返回组装后可保存' : '按名字存进浏览器（挂载树 + 姿势）';
  // #23 换人/翻面按钮的可点性随清单一起刷新：保存/删除成品后不需要进出台也能换人
  flipBtn.disabled = !staged;
  centerStageBtn.disabled = !acts.length;
  swapBtn.disabled = !staged || !items.length;
  curtainBtn.disabled = !staged;
  curtainBtn.title = staged ? '幕布与布景：换幕布底色、摆布景道具（皮影姿态与已录键帧原样保留）' : '登台后可摆布景';
  flipBtn.title = staged ? '整副左右镜像：转身背对再转回来（快捷键 F，只翻最近操作的那一副）' : '登台后可转身';
  swapBtn.title = staged
    ? (items.length ? '主位皮影换成下一个成品：先松手再换，零残抓' : '还没有可换的成品：先在组装台保存一个')
    : '登台后可一键换人';
  renderRoster();                 // §7 右上那一栏和这里读同一份 roster，两处一起刷才不会各说各话
  renderMineTier();               // PART K §1：素材库「我的影人」那一档跟着同一份清单刷新
}

// —— PART B §7：右上「我的影人」——
// 官方精怪与自制成品共用同一条登台口（roster + applyRoster）：这一栏只把选角从右下那颗大按钮里搬出来，
// 存储、换角、物理重建一个都不新造。角色多时它自己滚，中央表演台不让步。
const rosterList = document.getElementById('roster-list');
const rosterCount = document.getElementById('roster-count');
const rosterTabs = document.getElementById('roster-tabs');
let rosterFilter = 'all';
const brandByName = new Map(BRAND_PRESETS.map(p => [p.name, p]));
// PART K §1：传统皮影走同一条登台口——首次登台按同名存进影人库，之后与官方精怪、自制成品完全同路。
// 来图影人（用户参考图分件）也走这一条口，不另开一套登台逻辑。
// PART 02 §4：人形皮影走同一条登台口——首次登台按同名存进影人库，之后与官方精怪、自制成品完全同路。
// 六款人形不提供任何专属登台/动画分支，只是同一份通用角色数据换了个来源。
const humanByName = new Map(HUMAN_PRESETS.map(p => [p.name, p]));
const stageMaker = new Map([
  ...BRAND_PRESETS.map(p => [p.name, () => createBrandPreset(p.id)]),
  ...HUMAN_PRESETS.map(p => [p.name, () => createHumanPreset(p.id)]),
]);

function rosterPick(n) {
  if (roster.includes(n)) {                          // 只撤最后一次登台的那一副，同名两实例逐个换下
    const at = roster.lastIndexOf(n);
    roster = [...roster.slice(0, at), ...roster.slice(at + 1)];
  } else roster = [...roster, n];
  return applyRoster();
}

function rosterDup(n) {
  if (roster.length >= 2 || !roster.includes(n)) return false;
  roster = [...roster, n];
  releaseHands();                                    // 再加一副先把两只手松开，别让旧手攥着新实例的杆
  return applyRoster();
}

// 官方精怪与传统皮影第一次登台＝按同名存进个人资源库（还是 archive 那一套键），之后和自制成品完全同路
function rosterStageBrand(name) {
  const make = stageMaker.get(name);
  if (!make) return false;
  if (!archive.listCharacters().some(c => c.name === name)) {
    const model = make();
    if (!model) { charSay('这个影人读不出来：请回造影台检查素材'); return false; }
    const r = archive.saveCharacterModel(model);
    if (!r.ok) { charSay(`存「${name}」没成功：${r.error || '资源库写不进去'}`); return false; }
  }
  return rosterPick(name);
}

function renderRoster() {
  if (!rosterList) return;
  const staged = state.mode === 'stage';
  const acts = staged ? stagedActors() : [];
  const full = acts.length >= 2;
  const items = archive.listCharacters();
  const rows = [];
  const row = (name, meta, thumb, kind) => {
    const count = roster.filter(x => x === name).length;
    const on = count > 0;
    const el = document.createElement('div');
    el.className = 'roster-item' + (on ? ' on' : '') + (name === rosterSel ? ' sel' : '');
    el.dataset.charName = name;
    el.dataset.charSel = name;
    const pic = thumb
      ? Object.assign(document.createElement('img'), { className: 'roster-thumb', src: thumb, alt: '', draggable: false })
      : Object.assign(document.createElement('span'), { className: 'roster-thumb is-letter', textContent: String(name).slice(0, 1) });
    const id = document.createElement('span');
    id.className = 'roster-id';
    const label = document.createElement('b');
    label.className = 'roster-name';
    label.textContent = name;
    const info = document.createElement('i');
    info.className = 'roster-meta';
    info.textContent = `${kind}${name === rosterSel && !on ? ' · 已选中' : ''}${meta ? ` · ${meta}` : ''}${count ? ` · 台上${count}副` : ''}`;
    id.append(label, info);
    const preset = stageMaker.get(name);
    const btn = document.createElement('button');
    btn.className = 'char-btn' + (on ? ' on' : '');
    btn.dataset.charPick = name;
    btn.textContent = on ? '换下' : '上台';
    btn.disabled = !staged;
    btn.title = !staged ? '先点「登台表演」再选角'
      : on ? `把这副「${name}」最后一次登台的实例换下台`
      : full ? '台上已有两副：先「换下」一个'
      : brandByName.has(name) ? `把官方精怪「${name}」请上台：首次登台会按同名存进你的影人库`
      : preset ? `把人形皮影「${name}」请上台：首次登台会按同名存进你的影人库`
      : `把「${name}」请上台（独立三根操纵杆）`;
    const ops = document.createElement('span');
    ops.className = 'roster-ops';
    ops.append(btn);
    if (on && !full) {
      const add = document.createElement('button');
      add.className = 'char-btn';
      add.dataset.charDup = name;
      add.textContent = '再加';
      add.title = '同一个成品再上一副：两只手各演各的，杆号互不干扰';
      ops.append(add);
    }
    el.append(pic, id, ops);
    return el;
  };
  if (rosterFilter !== 'mine') for (const p of BRAND_PRESETS) rows.push(row(p.name, '', p.thumbnail, '官'));
  if (rosterFilter === 'all') for (const p of HUMAN_PRESETS) rows.push(row(p.name, '', p.thumbnail, '人'));
  if (rosterFilter !== 'brand') for (const c of items.filter(x => !brandByName.has(x.name) && !humanByName.has(x.name))) rows.push(row(c.name, `${c.pieces}件`, null, '我'));
  if (stagedAssembly && rosterFilter !== 'brand' && !rows.some(el => el.dataset.charName === stagedAssembly.name)) {
    rows.push(row(stagedAssembly.name, `${stagedAssembly.parts.length}件`, null, '我'));
  }
  if (!rows.length) {
    const tip = document.createElement('p');
    tip.className = 'roster-empty';
    tip.textContent = rosterFilter === 'mine'
      ? '还没有自制成品：回造影台拼一副，按名字保存后就在这里出现。'
      : '这里一个影人都没有：上面切「精怪」挑官方形象，或回造影台自制后保存。';
    rosterList.replaceChildren(tip);
  } else rosterList.replaceChildren(...rows);
  if (rosterCount) {
    rosterCount.textContent = staged
      ? `台上 ${acts.length}/2：${rosterLabel() || acts.map(a => a.name).join('、') || '空台'}`
        + (rosterNotice ? ` · ${rosterNotice}` : '')
      : rosterSel ? `已选中 ${rosterSel}：点卡上的「上台」放上去（先点卡片只选中）` : '登台后可选 1–2 副，一只手一副';
  }
  if (rosterTabs) for (const b of rosterTabs.querySelectorAll('[data-roster-filter]')) {
    const on = b.dataset.rosterFilter === rosterFilter;
    b.setAttribute('aria-pressed', String(on));
    b.classList.toggle('active', on);
  }
}
if (rosterTabs) rosterTabs.onclick = ev => {
  const tab = ev.target.closest('[data-roster-filter]');
  if (!tab) return;
  rosterFilter = tab.dataset.rosterFilter;
  renderRoster();
};

charList.onclick = ev => {
  const more = ev.target.closest('[data-char-more]');
  if (more) {
    charMoreOpen = charMoreOpen === more.dataset.charMore ? null : more.dataset.charMore;
    more.parentElement.classList.toggle('open', charMoreOpen === more.dataset.charMore);
    return;
  }
  const gen = ev.target.closest('[data-char-card]');
  if (gen) { openCardPane(gen.dataset.charCard); return; }
  const edit = ev.target.closest('[data-char-edit]');
  if (edit) {
    if (state.mode === 'stage') return;
    guardUnsaved(`「${edit.dataset.charEdit}」`, () => {
      const model = archive.getCharacterModel(edit.dataset.charEdit);
      if (!model) { charSay('这份成品读不出来：可能已被删掉'); return; }
      dispatch({ type: 'loadCharacter', character: model, name: model.name });
      nameInput.value = model.name;
      charSay(`已取回「${model.name}」继续改：改完按同名保存即覆盖`);
    });
    return;
  }
  const dup = ev.target.closest('[data-char-dup]');
  if (dup) { rosterDup(dup.dataset.charDup); return; }
  const pick = ev.target.closest('[data-char-pick]');
  if (pick) {
    const n = pick.dataset.charPick;
    // PART 05 §2：影人卡上那颗「再次登台」在造影台也要按得动——先把这一副取回台面，再走原来那条登台路
    if (state.mode !== 'stage') {
      const model = archive.getCharacterModel(n);
      if (!model) { charSay('这份成品读不出来：可能已被删掉'); return; }
      setCapture(false);
      dispatch({ type: 'loadCharacter', character: model, name: model.name });
      nameInput.value = model.name;
      enterStageFlow();
      charSay(`已带着「${n}」进演影台：三根杆就是它自己的件`);
      return;
    }
    if (!roster.includes(n) && stagedActors().length >= 2) {
      rosterNotice = '舞台已满，请先换下一副。';
      renderRoster();
      return;
    }
    if (stageMaker.has(n) && stagedAssembly?.name !== n && !roster.includes(n)) rosterStageBrand(n);
    else rosterPick(n);
    return;
  }
  // PART 04 §6：卡片本体＝选中。整颗卡（除按钮外）都是热区，不必精准去戳那颗小按钮。
  const sel = ev.target.closest('[data-char-sel]');
  if (sel) {
    rosterSel = sel.dataset.charSel;
    renderRoster();
    charSay(`已选中「${rosterSel}」：点这张卡上的「上台」才放上去，台上暂时不动`);
    return;
  }
  const copy = ev.target.closest('[data-char-copy]');
  if (copy) {
    const n = copy.dataset.charCopy;
    const r = archive.copyCharacter(n, freeCopyName(n));
    charSay(r.ok ? `已复制成「${r.name}」：原件不动，副本随便改` : `复制失败：${r.error}`);
    return;
  }
  const rename = ev.target.closest('[data-char-rename]');
  if (rename) {
    if (state.mode === 'stage') return;
    inlineRename(rename.closest('.char-item'), rename.dataset.charRename);
    return;
  }
  const del = ev.target.closest('[data-char-del]');
  if (!del) return;
  const n = del.dataset.charDel;
  if (!confirmArm('char', n, renderCharList)) { charSay(`再点一次「确认删？」才真的删掉「${n}」`); return; }
  const gone = archive.getCharacterModel(n);
  archive.deleteCharacter(n);
  if (gone) workcard.dropThumb(gone);      // PART 05 §2：删成品把那张封面一起清掉，本地库里不留孤图
  charSay(`已删掉「${n}」：只动这台浏览器里的存档`);
  if (roster.includes(n) && stagedAssembly?.name !== n) {
    roster = roster.filter(x => x !== n);
    if (applyRoster()) return;
  }
  renderCharList();
};
// §7 右上那一栏复用同一条选角码路（上台/换下/再加/官方精怪建档），不另写一套 roster 变更逻辑。
if (rosterList) rosterList.onclick = charList.onclick;

function saveCurrent() {
  const r = archive.saveCharacter(nameInput.value, state.entities, state.mounts);
  if (r.ok) { nameInput.value = ''; unsavedWork = false; refreshCharThumb(r.name); }   // 存进去了，「别把它冲掉」这道问就该闭上
  charSay(r.ok ? `已保存「${r.name}」（${r.pieces} 件）` : `保存失败：${r.error}`);
}
saveBtn.onclick = saveCurrent;
nameInput.onkeydown = ev => { if (ev.key === 'Enter') saveCurrent(); };

// —— 模块6「我的影坊」：影人行的复制/改名/删除二次确认 + 我的演出（键帧与片子进 IndexedDB）——
// 分工是硬的：角色结构化数据继续走 archive 的 localStorage 旧键；一段演出的键帧（几十秒就几百 KB）
// 和导出的 MP4 一律进 vault.js 的 IndexedDB，绝不 Base64 进 localStorage。
const perfListEl = document.getElementById('perf-list');
const perfHintEl = document.getElementById('perf-hint');
const pending = new Map();          // 'char' | 'perf' → { id, timer }：第一下只是问「确认？」

function confirmArm(kind, id, redraw) {
  const cur = pending.get(kind);
  if (cur && cur.id === id) { clearTimeout(cur.timer); pending.delete(kind); return true; }
  if (cur) clearTimeout(cur.timer);
  pending.set(kind, { id, timer: setTimeout(() => { pending.delete(kind); redraw(); }, 3000) });
  redraw();
  return false;
}
const armedFor = kind => (pending.get(kind) || {}).id || null;

// —— PART 04 §4：一份还没保存的作品，不该被「顺手点了一下别的素材」就冲掉 ——
// 只认会改创作数据的那几类 dispatch：换页签、选零件、开合面板、选布景都不算动过笔。
// 保护不是让人多点一次：换人之前先把台面上这份按进「最近草稿」，一次点击就换、旧的那份也还回得来。
const UI_ONLY_ACTIONS = new Set(['select', 'setMode', 'setAutoSnap', 'setConnectionTool', 'showAssemblyCheck',
  'setEditMode', 'setRodSlot', 'setAddControlMode', 'sceneSelect', 'sceneEdit']);
let unsavedWork = false;
let draftHold = false;          // 草稿刚被换下来的旧作品占住：新的一份真落笔改过，自动存才重新接管这一格
subscribe((s, action) => {
  if (action.type === 'loadCharacter' || action.type === 'startBlank') { unsavedWork = false; return; }
  if (UI_ONLY_ACTIONS.has(action.type)) return;
  draftHold = false;
  unsavedWork = s.entities.length > 0 || (s.scene?.items?.length || 0) > 0;
});
function guardUnsaved(label, go) {
  if (!unsavedWork) return go();
  unsavedWork = false;
  draftHold = true;
  const msg = `台面上这份还没存过：换成${label}之前已替你按进「最近草稿」，点左下角「接回草稿」能拿回来（要永久留下就到「留影」按名字保存）`;
  // 这一句必须在造影台看得见：charSay 那一条住在「留影」面板里，面板收着时人是看不到它的
  setEditNote(msg, 9000);
  charSay(msg);
  Promise.resolve(saveDraftNow()).catch(() => { }).then(go);
  return true;
}

function freeCopyName(base) {
  const taken = new Set(archive.listCharacters().map(c => c.name));
  let n = `${base}·副本`;
  for (let i = 2; taken.has(n); i++) n = `${base}·副本${i}`;
  return n;
}

function inlineRename(row, from) {
  // 卡化之后名字那颗 span 挂在 .ws-card-head 里，不再是 row 的直接子节点：
  // 照旧在 row 上 replaceChild 会抛 NotFoundError，界面上就是「点了改名什么也没发生」。
  const label = row.querySelector('span');
  if (!label) return;
  const input = document.createElement('input');
  input.className = 'char-name';
  input.value = from;
  input.setAttribute('aria-label', `给「${from}」改个名`);
  (label.parentNode || row).replaceChild(input, label);
  input.focus();
  input.select();
  let done = false;
  const commit = keep => {
    if (done) return;
    done = true;
    const to = String(input.value || '').trim();
    if (!keep || !to || to === from) { renderCharList(); return; }
    const r = archive.renameCharacter(from, to);
    if (r.ok) {
      roster = roster.map(x => x === from ? to : x);
      applyRoster();
      charSay(`已改名「${to}」：还是同一个角色编号，不是又造一个`);
    } else charSay(`改名没成：${r.error}`);
  };
  input.onkeydown = ev => {
    ev.stopPropagation();                        // 别让全局快捷键把这次输入当成一次按键指令
    if (ev.key === 'Enter') commit(true);
    else if (ev.key === 'Escape') commit(false);
  };
  input.onblur = () => commit(true);
}

// —— 模块6：创作草稿自动保存（走 IndexedDB，不进 localStorage）——
const DRAFT_ASSET = 'draft:v1';
const draftNoteEl = document.getElementById('draft-note');
let draftTimer = 0;

function showDraftNote(at) {
  if (!draftNoteEl) return;
  draftNoteEl.replaceChildren();
  if (!at) return;
  const t = new Date(at).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const span = document.createElement('span');
  span.textContent = `创作草稿自动存在这台浏览器（${t}），只留最新一份，不承诺跨设备同步。`;
  const btn = document.createElement('button');
  btn.className = 'char-btn';
  btn.id = 'draft-restore';
  btn.type = 'button';
  btn.textContent = '接回草稿';
  btn.title = '把这份草稿取回组装台继续改（现在台面上的东西先进撤销栈，Ctrl+Z 退得回来）';
  btn.onclick = async () => {
    const d = await vault.getAsset(DRAFT_ASSET);
    if (!d || !d.character) { showDraftNote(null); return; }
    guardUnsaved('那份草稿', () => {
      dispatch({ type: 'loadCharacter', character: d.character, name: d.character.name });
      nameInput.value = d.character.name;
      charSay(`已接回 ${t} 的草稿：改完按同名保存即入库`);
    });
  };
  draftNoteEl.append(span, btn);
}

async function saveDraftNow() {
  if (state.mode !== 'assemble' || !state.entities.length) return;
  const character = archive.draftFromAssembly(state.characterName);
  if (!character) return;
  const r = await vault.putAsset(DRAFT_ASSET, { at: Date.now(), character });
  if (r.ok) showDraftNote(Date.now());
}

// 手停 1.5 秒存一次草稿；登台不触发（登台那一刻的成品走自动入库）
// draftHold：刚被 guardUnsaved 换下来的那份占着草稿位，新的一份还没落笔前不许顶掉它
subscribe(() => {
  if (state.mode !== 'assemble' || draftHold) return;
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveDraftNow, 1500);
});
vault.getAsset(DRAFT_ASSET).then(d => { if (d && d.character) showDraftNote(d.at); });

// —— 模块6：我的演出。按一次「结束录制」就自动收进来；回放/导出/删除都从本地库取 ——
function perfBtn(attr, id, text, title) {
  const b = document.createElement('button');
  b.className = 'char-btn';
  b.dataset[attr] = id;
  b.textContent = text;
  b.title = title;
  return b;
}

let perfSayTimer = 0;
function perfSay(msg) {
  if (!perfHintEl) return;
  perfHintEl.textContent = msg;
  clearTimeout(perfSayTimer);
  perfSayTimer = setTimeout(renderPerfList, 5000);
}

function renderPerfList() {
  if (!perfListEl) return;
  const rows = vault.listPerformances();
  const empty = document.getElementById('perf-empty');
  if (empty) empty.hidden = rows.length > 0;
  perfHintEl.textContent = rows.length
    ? `共 ${rows.length} 场：键帧与片子都存在这台浏览器的本地库（IndexedDB），换设备或清缓存就没了。`
    : '还没有演过的段子：去「演影」录一段，按结束录制就自动收在这儿。';
  perfListEl.replaceChildren(...rows.map(p => {
    const row = document.createElement('div');
    row.className = 'char-item ws-card';
    row.dataset.perfName = p.id;
    // PART 05 §3：封面就用这一场当时登的第一副影人（roster 里存的是名字，读不回就画成斜纹空壳并说清楚）
    const img = document.createElement('img');
    img.className = 'ws-thumb';
    img.alt = '';
    img.dataset.perfThumb = p.id;
    fillPerfThumb(img, p);
    const head = document.createElement('div');
    head.className = 'ws-card-head';
    const label = document.createElement('span');
    label.textContent = p.name;
    const meta = document.createElement('i');
    meta.textContent = `${Number(p.duration).toFixed(1)}s · ${p.keys}帧${p.hasVideo ? ' · 已有片' : ''}`;
    head.append(label, meta);
    const info = document.createElement('p');
    info.className = 'ws-meta';
    info.textContent = (Array.isArray(p.roster) && p.roster.length)
      ? `登场：${p.roster.join('、')}${p.hasVideo ? ' · 已导过片子' : ' · 还没导出过'}`
      : '这一场没记下登场名单：回放时仍按当时的键帧重演';
    const armed = armedFor('perf') === p.id;
    const del = perfBtn('perfDel', p.id, armed ? '确认删？' : '删除',
      armed ? '再点一次真的删掉这一场（键帧和片子一起清；3 秒内不点就自己收回）' : '删除这一场：会先问第二次');
    if (armed) del.classList.add('on');
    row.append(img, head, info, (() => {
      const acts = document.createElement('div');
      acts.className = 'ws-acts';
      acts.append(
        perfBtn('perfPlay', p.id, '回放', '按这一场的键帧原地重演：先切到演影档，并把台上换成当时登的那几副'),
        perfBtn('perfExport', p.id, '导出 MP4', '把这一场逐帧重绘成 MP4：给你下载，也存回这一场的记录'),
        perfBtn('perfRename', p.id, '改名', '就地改个演出名：还是同一场，键帧与片子都不动'),
        del);
      return acts;
    })());
    return row;
  }));
}

// 演出封面的兜底：第一副影人读得回来就复用影人卡那套缩略图，读不回（成品已删）就明确标成空壳
function fillPerfThumb(imgEl, row) {
  const first = Array.isArray(row.roster) ? row.roster.find(Boolean) : '';
  if (!first || !archive.getCharacterModel(first)) { imgEl.classList.add('lost'); imgEl.alt = '这场登过的影人已不在库里'; return; }
  fillCharThumb(imgEl, first);
}

// PART 05 §3：改名接上 vault.renamePerformance —— 这条底层函数早就有，一直没界面
function renamePerf(row, id) {
  const label = row.querySelector('.ws-card-head span');
  const from = (label && label.textContent) || '';
  if (!label) return;
  const input = document.createElement('input');
  input.className = 'char-name';
  input.value = from;
  input.setAttribute('aria-label', '给这一场演出改个名');
  label.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const commit = async keep => {
    if (done) return;
    done = true;
    const to = String(input.value || '').trim();
    if (!keep || !to || to === from) { renderPerfList(); return; }
    const r = await vault.renamePerformance(id, to);
    renderPerfList();
    perfSay(r && r.ok ? `这一场改叫「${to}」了：键帧和片子都还在原来那一场`
      : `改名没成：${(r && r.error) || '这一场读不回来'}`);
  };
  input.onkeydown = ev => {
    ev.stopPropagation();
    if (ev.key === 'Enter') commit(true);
    else if (ev.key === 'Escape') commit(false);
  };
  input.onblur = () => commit(true);
}

async function perfClipOf(id) {
  const clip = await vault.loadPerformance(id);
  if (!clip) perfSay('这一场的键帧读不出来：本地库可能被清过，或换了一台电脑');
  return clip || null;
}

// 回放要演的是「那一场」：先确保在演影档，再把台上换成当时登的那几副成品
function perfStageReady(id) {
  const row = vault.listPerformances().find(p => p.id === id);
  if (state.mode !== 'stage') { setCapture(false); enterStageFlow({ playback: true }); }
  const want = row && Array.isArray(row.roster) ? row.roster.filter(Boolean).slice(0, 2) : [];
  if (want.join('|') !== roster.join('|')) {
    roster = want;
    if (!applyRoster({ playback: true })) { setCapture(true); return false; }
  }
  setCapture(false);
  return true;
}

async function replayPerf(id) {
  const clip = await perfClipOf(id);
  if (!clip) return;
  if (!perfStageReady(id)) return;
  applyScene(clip.scene);        // PART K §7：布景跟着这一场回来；旧档没有这一格就原样打开
  tl.loadClip(clip);
  tl.play();
  perfSay('正在按这一场的键帧重演…');
}

async function exportPerf(id) {
  if (exporting) { perfSay('正在导另一场：先等那一段完'); return; }
  const clip = await perfClipOf(id);
  if (!clip) return;
  if (!perfStageReady(id)) return;
  applyScene(clip.scene);        // 导出走的是同一条重演路：那一场摆了什么布景，就导什么布景
  tl.loadClip(clip);
  exporting = true;
  exportBtn.disabled = true;
  exportBtn.textContent = '导出中…';
  try {
    const canvas = document.createElement('canvas');
    const r = await exportVideo(canvas, tl, { width: 1280, height: 720, rate: 30 });
    const s = await vault.putVideo(id, r.blob);
    saveBlob(r.blob, `皮影演出-${Math.round(r.duration)}秒.mp4`);
    renderPerfList();
    perfSay(s.ok ? `已导出 ${Math.round(r.duration)} 秒：片子也存回这一场，下次不用重导`
      : `已导出，但没存进本地库：${s.error}`);
  } catch (e) {
    renderPerfList();
    perfSay('导出失败：' + String((e && e.message) || e));
  } finally {
    exporting = false;
    exportBtn.disabled = false;
    exportBtn.textContent = '导出 MP4';
  }
}

if (perfListEl) perfListEl.onclick = async ev => {
  const hit = ev.target.closest('[data-perf-play],[data-perf-export],[data-perf-rename],[data-perf-del]');
  if (!hit) return;
  if (hit.dataset.perfPlay) return replayPerf(hit.dataset.perfPlay);
  if (hit.dataset.perfExport) return exportPerf(hit.dataset.perfExport);
  if (hit.dataset.perfRename) return renamePerf(hit.closest('.char-item'), hit.dataset.perfRename);
  const id = hit.dataset.perfDel;
  if (!confirmArm('perf', id, renderPerfList)) { perfSay(`再点一次「确认删？」才真的删掉这一场`); return; }
  await vault.deletePerformance(id);
  renderPerfList();
  perfSay('已删掉这一场：键帧与片子一起从本地库里清了');
};

// 录完即入库（只有点按钮结束录制会发这个事件，探针直接调 stop() 不会塞档）
document.addEventListener('piying2:recorded', async ev => {
  const clip = ev.detail;
  if (!clip || !Array.isArray(clip.keys) || !clip.keys.length) return;
  const who = rosterLabel() || (String(state.characterName || '').trim() || '组装体');
  const stamp = new Date().toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const id = vault.perfId();
  // PART K §7：布景挂在同一份 clip 上，复用现有演出存档结构（IndexedDB piying2.vault/clips），不另开一格
  if (!clip.scene) clip.scene = snapshotScene();
  const r = await vault.savePerformance({
    id, name: `${who} · ${stamp}`, at: Date.now(),
    duration: Number(clip.duration) || 0, keys: clip.keys.length, roster: [...roster], clip,
  });
  renderPerfList();
  if (r.ok) perfSay(`已自动收进「我的演出」：${r.perf.name}`);
  else perfSay(`这一段没能存下：${r.error}`);
});

// —— PART 05 §1：影坊整页的三块收藏（我的影人／我的演出／我的影笺）——
// 「留影」从浮在舞台一角的一块面板，改成 header 以下铺满的一页：三分类各占一屏、各有选中态与空态。
// 存储口径一个字都没改：影人还是 archive 那套 localStorage 旧键，演出还是 vault.js 的 IndexedDB，
// 影笺走 card.js 同一份本地库（图进 IndexedDB，索引进 localStorage 的小数组）。
const wsTabBtns = [...document.querySelectorAll('[data-ws-tab]')];
const wsPaneById = new Map([...document.querySelectorAll('[data-ws-pane]')].map(el => [el.dataset.wsPane, el]));
let wsTab = 'chars';

function showWsTab(which) {
  if (!wsPaneById.has(which)) which = 'chars';
  wsTab = which;
  for (const b of wsTabBtns) {
    const on = b.dataset.wsTab === which;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  }
  for (const [k, el] of wsPaneById) {
    const on = k === which;
    el.classList.toggle('on', on);
    el.hidden = !on;                       // 类管显示，hidden 管读屏：两块一起给，别只留一个
  }
  // 切到哪块就把那一块刷成最新：刚录完、刚保存、刚画过卡，都不必退出重进这一页才看得见
  if (which === 'chars') renderCharList();
  else if (which === 'perfs') renderPerfList();
  else { renderCardChars(); renderCardList(); }
}
const wsTabsEl = document.querySelector('.ws-tabs');
if (wsTabsEl) wsTabsEl.onclick = ev => {
  const tab = ev.target.closest('[data-ws-tab]');
  if (tab) showWsTab(tab.dataset.wsTab);
};

// —— PART 05 §4/§5：作品卡（影笺）——
// 画的是「已保存的那一份创作」：一律 archive.getCharacterModel(名字) 读回 v2 实例再画，
// 所以卡上的零件／位置／旋转／缩放／颜色／透明叠色与图层次序都和当时存下的一致，且不含任何编辑期元素。
const cardUI = {
  bgs: document.getElementById('card-bgs'),
  char: document.getElementById('card-char'),
  title: document.getElementById('card-title'),
  author: document.getElementById('card-author'),
  make: document.getElementById('card-make'),
  preview: document.getElementById('card-preview'),
  list: document.getElementById('card-list'),
  empty: document.getElementById('card-empty'),
  hint: document.getElementById('card-hint'),
};
let cardBg = workcard.CARD_BGS[0].id;
let cardDraft = null;          // 刚画好、还没存进影笺的那一张：{ cv, title, charName }
let cardViewing = null;        // PART 06 §4：预览位上摆的是影笺里已存下的哪一张（点纹样时要按它的创作内容立刻重画）
const CARD_BG_KEY = 'piying2.cardBg';   // PART 06 §4：所选背景纹样要记住，重开影笺还是它
let cardBusy = false;
const cardUrls = [];           // 这一页里挂出去的对象地址，重画清单前统一收回

function cardSay(msg) { if (cardUI.hint) cardUI.hint.textContent = msg; }

function renderCardSwatches() {
  if (!cardUI.bgs) return;
  // PART 06 §4：四块纯色圆点撤掉，换成三套正式纹样的**实际缩略图**（就用卡片背景那同一张 PNG，所见即所得）。
  //   「墨青」没有官方纹样对应（pattern=null），按 §2 不拿别套冒充，所以它不进这一排按钮；老影笺存的 ink 仍读得回来。
  const opts = workcard.CARD_BGS.filter(b => b.pattern);
  if (!opts.some(b => b.id === cardBg)) cardBg = opts[0].id;
  cardUI.bgs.replaceChildren(...opts.map(b => {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'ws-bg' + (b.id === cardBg ? ' on' : '');
    el.dataset.cardBg = b.id;
    el.style.backgroundImage = 'url("' + b.pattern + '")';
    el.style.backgroundColor = b.value;
    el.title = `背景纹样：${b.name}（点一下就按它重画当前这张）`;
    el.setAttribute('aria-label', `背景纹样 ${b.name}`);
    return el;
  }));
}

function renderCardChars(prefer) {
  if (!cardUI.char) return;
  const items = archive.listCharacters();
  const keep = prefer || cardUI.char.value || (items[0] && items[0].name) || '';
  cardUI.char.replaceChildren(...items.map(c => {
    const o = document.createElement('option');
    o.value = c.name;
    o.textContent = c.name;
    return o;
  }));
  cardUI.char.value = items.some(c => c.name === keep) ? keep : '';
  cardUI.char.disabled = !items.length;
  if (cardUI.make) cardUI.make.disabled = !items.length || cardBusy;
}

// 预览位既给「刚画好还没存的」也用给「影笺里已经存下的」，两种都配一颗下载，未存的那张多一颗入库
function paintPreview(src, opt) {
  if (!cardUI.preview) return;
  const img = document.createElement('img');
  img.src = src;
  img.alt = opt.alt || '作品卡预览';
  const row = document.createElement('div');
  row.className = 'ws-preview-row';
  const dl = document.createElement('button');
  dl.type = 'button';
  dl.className = 'tl-btn';
  dl.textContent = '下载高清 PNG';
  dl.dataset.cardDl = opt.id || 'draft';
  dl.title = '按 1080×1440 原图下载这张影笺，可以直接转发';
  row.append(dl);
  if (!opt.id) {
    const keep = document.createElement('button');
    keep.type = 'button';
    keep.className = 'tl-btn';
    keep.textContent = '存进我的影笺';
    keep.dataset.cardKeep = '1';
    keep.title = `收进这台浏览器的收藏位（最多留最近 ${workcard.CARD_MAX} 张）`;
    row.append(keep);
  }
  const cap = document.createElement('span');
  cap.className = 'ws-gen-cap';
  cap.textContent = opt.cap || '';
  row.append(cap);
  cardUI.preview.replaceChildren(img, row);
  cardUI.preview.hidden = false;
}

async function makeCard() {
  if (!cardUI.make || cardBusy) return;
  const name = cardUI.char ? cardUI.char.value : '';
  const model = name && archive.getCharacterModel(name);
  if (!model) { cardSay('先挑一副影人：要真的存进过「我的影人」才画得出作品卡'); return; }
  const title = String(cardUI.title?.value || '').trim() || model.name;
  cardBusy = true;
  cardUI.make.disabled = true;
  cardUI.make.textContent = '绘制中…';
  cardSay('正在按这份保存下来的创作画这张影笺…');
  const cv = await workcard.withTimeout(workcard.renderWorkCard({
    character: model, title, author: String(cardUI.author?.value || '').trim(), bg: cardBg,
  }), 20000);
  cardBusy = false;
  cardUI.make.disabled = false;
  cardUI.make.textContent = '生成作品卡';
  if (!cv) { cardSay('这张影笺没画出来：这台浏览器不给力，换一副影人或稍后再试'); return; }
  cardDraft = { cv, title, charName: model.name, model, author: String(cardUI.author?.value || '').trim(), bg: cardBg };
  paintPreview(cv.toDataURL('image/png'), { cap: '1080×1440 · 还没存进影笺', alt: `${title} 的作品卡` });
  cardSay(`已按「${model.name}」真实保存的零件画好：下载即这张高清图，按「存进我的影笺」才收进下面这列`);
}

function renderCardList() {
  if (!cardUI.list) return;
  while (cardUrls.length) URL.revokeObjectURL(cardUrls.pop());
  const rows = workcard.listCards();
  if (cardUI.empty) cardUI.empty.hidden = rows.length > 0;
  cardUI.list.replaceChildren(...rows.map(c => {
    const row = document.createElement('div');
    row.className = 'char-item ws-card';
    row.dataset.cardId = c.id;
    const img = document.createElement('img');
    img.className = 'ws-thumb';
    img.alt = '';
    workcard.cardBlobURL(c.id).then(url => {
      if (!url) { img.classList.add('lost'); img.alt = '这张影笺的图读不回来'; return; }
      cardUrls.push(url);
      img.src = url;
    });
    const head = document.createElement('div');
    head.className = 'ws-card-head';
    const label = document.createElement('b');
    label.textContent = c.title;
    const meta = document.createElement('i');
    meta.textContent = new Date(c.at || Date.now()).toLocaleDateString('zh-CN');
    head.append(label, meta);
    const info = document.createElement('p');
    info.className = 'ws-meta';
    const bg = workcard.CARD_BGS.find(b => b.id === c.bg);
    info.textContent = `${c.charName || '未署名影人'} · ${bg ? bg.name : '品牌'}纹样 · 1080×1440`;
    const acts = document.createElement('div');
    acts.className = 'ws-acts';
    const armed = armedFor('card') === c.id;
    for (const [attr, title] of [
      ['cardView', '把这一张放到上面的预览位：看清了再决定下载还是删掉'],
      ['cardDl', '按原图下载这张影笺的 PNG，可直接转发'],
      ['cardDel', armed ? '再点一次真的删掉这一张（图与索引一起清；3 秒内不点就自己收回）' : '删除这一张影笺：会先问第二次'],
    ]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'char-btn' + (attr === 'cardDel' && armed ? ' on' : '');
      b.dataset[attr] = c.id;
      b.textContent = attr === 'cardDel' ? (armed ? '确认删？' : '删除') : attr === 'cardView' ? '看' : '下载';
      b.title = title;
      acts.append(b);
    }
    row.append(img, head, info, acts);
    return row;
  }));
}

async function downloadSavedCard(id, title) {
  const url = await workcard.cardBlobURL(id);
  if (!url) { cardSay('这张影笺的图读不回来：本地库可能被清过，或换了一台电脑'); return; }
  const a = document.createElement('a');
  a.href = url;
  a.download = `${String(title || '作品卡').replace(/[\\/:*?"<>|]/g, '')}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// PART 06 §4：点任一纹样＝当前这张卡立即更新，不再要求「再按一次生成」。四处一致＝预览／生成后／存入影笺／下载 PNG 走同一份画布。
if (cardUI.bgs) cardUI.bgs.onclick = ev => {
  const hit = ev.target.closest('[data-card-bg]');
  if (!hit) return;
  cardBg = hit.dataset.cardBg;
  renderCardSwatches();
  try { localStorage.setItem(CARD_BG_KEY, cardBg); } catch { }
  redrawCardNow();
};

async function redrawCardNow() {
  const from = cardDraft || cardViewing;
  if (!from) { cardSay('背景纹样已选好：下面按「生成作品卡」画出来就是它'); return; }
  if (cardBusy) return;
  const model = from.model || (from.charName && archive.getCharacterModel(from.charName));
  if (!model) { cardSay('这张影笺的创作内容读不回来了：换一副影人重新生成'); return; }
  cardBusy = true;
  const cv = await workcard.withTimeout(workcard.renderWorkCard({
    character: model, title: from.title, author: from.author || '', bg: cardBg,
  }), 20000);
  cardBusy = false;
  if (!cv) { cardSay('这张影笺没画出来：这台浏览器不给力，稍后再试'); return; }
  const bgName = (workcard.CARD_BGS.find(b => b.id === cardBg) || {}).name || '所选';
  cardDraft = { cv, title: from.title, charName: model.name, model, author: from.author || '', bg: cardBg };
  cardViewing = null;
  paintPreview(cv.toDataURL('image/png'), { cap: cv.cardKind === 'merch' ? '官方文创原图 · 1080×1440' : `${bgName}纹样 · 还没存进影笺`, alt: `${from.title} 的作品卡` });
  cardSay(`已按「${bgName}」当场重画：预览＝下载 PNG＝存进影笺都是这一张`);
}
if (cardUI.char) cardUI.char.onchange = () => {
  if (cardUI.title && !String(cardUI.title.value || '').trim()) cardUI.title.value = cardUI.char.value || '';
  cardSay('');
};
if (cardUI.make) cardUI.make.onclick = makeCard;

if (cardUI.preview) cardUI.preview.onclick = async ev => {
  if (ev.target.closest('[data-card-keep]')) {
    if (!cardDraft) { cardSay('上面还没有刚画好的影笺'); return; }
    const r = await workcard.putCard(cardDraft.cv, {
      character: cardDraft.model, title: cardDraft.title, author: cardDraft.author, bg: cardDraft.bg,
    });
    if (!r.ok) { cardSay(`影笺没存下：${r.error}`); return; }
    cardDraft = null;
    renderCardList();
    cardSay(`已存进「我的影笺」：${r.card.title}`);
    return;
  }
  const dl = ev.target.closest('[data-card-dl]');
  if (!dl) return;
  const id = dl.dataset.cardDl;
  if (id === 'draft') {
    if (!cardDraft) { cardSay('先按「生成作品卡」画一张'); return; }
    const r = await workcard.downloadCanvas(cardDraft.cv, cardDraft.title);
    if (!r.ok) cardSay(`下载没能生成：${r.error}`);
    return;
  }
  const row = workcard.listCards().find(c => c.id === id);
  await downloadSavedCard(id, row && row.title);
};

if (cardUI.list) cardUI.list.onclick = async ev => {
  const view = ev.target.closest('[data-card-view]');
  if (view) {
    const row = workcard.listCards().find(c => c.id === view.dataset.cardView);
    const url = row && await workcard.cardBlobURL(row.id);
    if (!url) { cardSay('这张影笺的图读不回来：本地库可能被清过'); return; }
    cardUrls.push(url);
    cardDraft = null;
    cardViewing = row;      // PART 06 §4：这张也能直接被纹样按钮重画（重画出来的是新的一张，不动库里原来那张）
    if (row.bg && workcard.CARD_BGS.some(b => b.id === row.bg)) { cardBg = row.bg; renderCardSwatches(); }
    paintPreview(url, { id: row.id, cap: `已存进影笺 · 1080×1440`, alt: `${row.title} 的作品卡` });
    cardSay('上面就是这一张：直接下载即可，不用重画');
    return;
  }
  const dl = ev.target.closest('[data-card-dl]');
  if (dl) {
    const row = workcard.listCards().find(c => c.id === dl.dataset.cardDl);
    return downloadSavedCard(dl.dataset.cardDl, row && row.title);
  }
  const del = ev.target.closest('[data-card-del]');
  if (!del) return;
  const id = del.dataset.cardDel;
  if (!confirmArm('card', id, renderCardList)) { cardSay(`再点一次「确认删？」才真的删掉这一张影笺`); return; }
  await workcard.deleteCard(id);
  if (cardUI.preview && !cardDraft) { cardUI.preview.hidden = true; cardUI.preview.replaceChildren(); }
  renderCardList();
  cardSay('已删掉这一张影笺：图与索引一起从这台浏览器里清了，影人和演出不受影响');
};

// 影人卡上那颗「生成作品卡」：切到影笺那一栏、把这一副填好，直接画一张出来
function openCardPane(name) {
  showWsTab('cards');
  renderCardChars(name);
  if (cardUI.title) cardUI.title.value = name || '';
  cardDraft = null;
  makeCard();
}

// —— 操纵杆开关（界面可达，接 timeline 的 setRodsEnabled）——
const rodsBox = document.getElementById('ctrl-rods');

function setRodsOn(on) {
  rodsBox.checked = on;
  setRodsEnabled(on);
}

function syncRodsBox() { rodsBox.checked = isRodsEnabled(); }
rodsBox.onchange = () => { setRodsEnabled(rodsBox.checked); renderAll(); };

// —— #24 灯影氛围开关：关=渲染树零属性（探针静态差）；开=相位按格时钟+拍点确定性推导 ——
const lampBox = document.getElementById('ctrl-lamp');
lampBox.onchange = () => { setLampFX(lampBox.checked); renderAll(); };

// 登台必须看得见杆；返回组装时把可见性交还成登台前的选择，组装默认值不动
let rodsBeforeStage = false;

function enterStageFlow({ separate = false, playback = false } = {}) {
  if (state.mode === 'stage') return;
  const issues = assemblyIssues();
  const unsafe = issues.cycles.length || issues.invalid.length;
  if (!playback && (unsafe || issues.empty || (issues.disconnected.length && !(separate && issues.roots === 2)))) {
    dispatch({ type: 'showAssemblyCheck' });
    return;
  }
  rodsBeforeStage = isRodsEnabled();
  assemblyBaseline = unsafe ? { entities: [], mounts: [] }
    : { entities: structuredClone(state.entities), mounts: structuredClone(state.mounts) };
  enterStageMode();                         // 先冻组装体，再按它建物理结构
  if (unsafe) {
    state.entities = [];
    state.mounts = [];
  }
  enterStage();
  if (!playback && stagedActors().length === 1) {
    const name = autoArchiveOnStage() || state.characterName || '当前组装体';
    stagedAssembly = currentCharacter(name);
    roster = [name];
    appliedRoster = [...roster];
    rosterSel = name;
  }
  setRodsOn(true);
  applyModeUi();
  if (!playback) positionStageActors();
  renderAll();
  playCurtain('open');                      // 幕布转场：纯渲染层，模式状态在上面已切换完毕
  maybeShowStageGuide();                    // #24 首次登台引导：只认「进台」这一步，看过记档不再弹
  // PART B §1/§2：登台不藏左右栏；PART C §5 起「全屏」这条入口整个撤了，页面只有普通窗口一种形态。
}

// 自动入库与登台名额分开。默认影人可建档，但不会覆盖库里已有的同名作品。
// 同名且还是同一个角色编号＝「这一个角色现在长什么样」，再登台就刷新那一份；
// 名字被别的角色占着才另起一个号，绝不静默覆盖别人的成品。
function autoArchiveOnStage() {
  if (!state.entities.length) return null;
  const name = String(state.characterName || '').trim();
  if (!name) return null;
  const items = archive.listCharacters();
  const holder = items.find(c => c.name === name);
  if (!state.characterId && holder) return null;
  const target = holder && holder.id !== state.characterId ? `${name}·${items.length + 1}` : name;
  const r = archive.saveCharacter(target, state.entities, state.mounts);
  return r.ok ? target : null;
}

function exitStageFlow() {
  if (state.mode !== 'stage') return;
  canvasApi.releaseStageTouches();          // 先松手，再出台：绝不留死抓取
  if (cameraOn()) toggleCamera();           // 模块4：退台就交还摄像头——手部区是演影的事，回组装台不继续吃画面（隐私＋省电）
  popSet('deck-curtain', false);            // PART K §6：布景面板是台上的工具，出台就收，不在造影台留一块浮层
  exitStage();
  exitStageMode();
  setRodsOn(rodsBeforeStage);
  roster = [];                              // 出台即散角：下次登台从组装体重新开始
  appliedRoster = [];
  stagedAssembly = null;
  rosterNotice = '';
  applyModeUi();
  renderAll();
  playCurtain('close');                     // 幕布转场：纯渲染层，模式状态在上面已切换完毕
}

modeBtn.onclick = () => {
  if (state.mode === 'stage') exitStageFlow();
  else enterStageFlow();
};
document.getElementById('props-body').addEventListener('click', ev => {
  if (ev.target.closest('[data-stage-separate]')) enterStageFlow({ separate: true });
});

// —— 阶段导航 / 留影面板 / 高级设置 / 沉浸舞台 ——
const phaseMakeBtn = document.getElementById('phase-make');
const phasePlayBtn = document.getElementById('phase-play');
const phaseSaveBtn = document.getElementById('phase-save');
const captureCloseBtn = document.getElementById('capture-close');
const capturePlayBtn = document.getElementById('capture-goto-play');

let captureOpen = false;

function syncPhase() {
  const staged = state.mode === 'stage';
  phaseMakeBtn.classList.toggle('active', !staged && !captureOpen);
  phasePlayBtn.classList.toggle('active', staged && !captureOpen);
  phaseSaveBtn.classList.toggle('active', captureOpen);
}

function setCapture(open) {
  captureOpen = !!open;
  document.body.classList.toggle('capture-open', captureOpen);
  // PART C §1：留影阶段不需要持续吃画面——进这块就把摄像头交还（含浮窗与骨架层的清理，都在 stop() 里）。
  // 回演影由用户自己按「启动摄像头」，我们不替他开。
  if (captureOpen && cameraOn()) toggleCamera();
  syncPhase();
  // PART 05 §1：影坊是一整页，进去就得把三块都刷成最新——刚录完、刚保存、刚画过卡都不用刷新页面才看得见
  if (captureOpen) {
    renderCharList();
    renderPerfList();
    renderCardSwatches();
    renderCardChars();
    renderCardList();
    showWsTab(wsTab);
  }
}

phaseMakeBtn.onclick = () => { setCapture(false); exitStageFlow(); };
phasePlayBtn.onclick = () => { setCapture(false); enterStageFlow(); };
phaseSaveBtn.onclick = () => setCapture(!captureOpen);
// PART C §5：全屏／退出全屏整条链路撤除（三个状态类与浏览器全屏 API 调用一并删干净，页面不再有自发进全屏的码路）。
// 用户自己按浏览器原生全屏时，页面走普通响应式栅格；这套自制的「假全屏」不再有任何入口，也不会被自动触发。
captureCloseBtn.onclick = () => setCapture(false);
capturePlayBtn.onclick = () => { setCapture(false); enterStageFlow(); };
// PART 05 §1：影坊整页顶上给一条明确的回程——「返回造影台」和顶栏「造影」走同一条码路，不另设状态
const captureMakeBtn = document.getElementById('capture-goto-make');
if (captureMakeBtn) captureMakeBtn.onclick = () => { setCapture(false); exitStageFlow(); };
// 模块4：导出按钮本体已经搬到「留影」面板里（#tl-export），旧的那枚「使用下方导出」代理按钮删掉了。
// PART B §7：右下那颗「角色管理」大按钮撤了——选角整块搬进右上「我的影人」，同一件事不再留两个入口。

// —— 跟手度滑杆：范围/默认值照 v1（20~100，步长 5，默认 60 → rodFollow=0.6），实时生效 ——
const followRange = document.getElementById('ctrl-rodfollow');
const followOut = document.getElementById('rodfollow-out');

function readRodFollow() {
  const v = followRange.valueAsNumber;
  followOut.textContent = String(v);
  setRodFollow(v / 100);
}
followRange.oninput = readRodFollow;
readRodFollow();

// —— 离幕滑杆（全局档）：0=贴幕，100=最远（放大 1.5×、模糊、变淡）。
// 拖动即 setFromSlider——按「最近操作为准」，手动碰滑杆就把摄像头那路的离幕整体收回滑杆。
// 录制中逐格采进键帧，回放/出片走同一条 depth.restore，画面逐帧重现。
const depthRange = document.getElementById('ctrl-depth');
const depthOut = document.getElementById('depth-out');

function readDepthSlider() {
  const v = depthRange.valueAsNumber;
  depthOut.textContent = String(v);
  setDepthSlider(v / 100);
  renderAll();                      // 属性面板里「这一副的离幕」也同步改数，两处读数不打架
}
depthRange.oninput = readDepthSlider;

// —— 导出 MP4：逐帧确定性重绘出片，clip 有拍点自动带鼓点音轨（recorder.js）——
const exportBtn = document.getElementById('tl-export');
let exporting = false;
let exportHintTimer = 0;

function exportHint(text) {
  exportBtn.textContent = text;
  clearTimeout(exportHintTimer);
  exportHintTimer = setTimeout(() => { exportBtn.textContent = '导出 MP4'; }, 2500);
}

exportBtn.onclick = async () => {
  if (exporting) return;
  if (!tl.info().keyCount) { exportHint('先录一段'); return; }
  exporting = true;
  exportBtn.disabled = true;
  exportBtn.textContent = '导出中…';
  try {
    const canvas = document.createElement('canvas');
    const r = await exportVideo(canvas, tl, { width: 1280, height: 720, rate: 30 });
    saveBlob(r.blob, `皮影表演-${Math.round(r.duration)}秒.mp4`);
    exportHint(r.audio === 'aac' ? '已导出·带鼓点' : '已导出');
  } catch (e) {
    exportBtn.title = String(e && e.message || e);
    exportHint('导出失败');
  } finally {
    exporting = false;
    exportBtn.disabled = false;
  }
};

renderAll();
applyModeUi();
renderPerfList();
try {                                    // PART 06 §4：上次选的背景纹样要记得住、重开正确恢复
  const last = localStorage.getItem(CARD_BG_KEY);
  if (last && workcard.CARD_BGS.some(b => b.id === last)) cardBg = last;
} catch { }
renderCardSwatches();          // PART 05：影坊那一页在没进之前就把三块内容备好，进去不是一片空
renderCardChars();
renderCardList();

// 首页直达演影沿用顶部按钮的登台检查与初始化。
const entryPhase = new URLSearchParams(location.search).get('phase');
if (entryPhase === 'play' || location.hash === '#phase-play') phasePlayBtn.click();
else if (entryPhase === 'save' || location.hash === '#phase-save') phaseSaveBtn.click();
