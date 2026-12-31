// #24 传统杆名首次引导：第一次登台弹一张「三根杆叫什么」的卡片，关掉记档、之后不再出现。
// 只在登台切换真正完成后弹（幕布转场结束），组装态/二次登台不打扰；关窗即写 localStorage。
import { state } from './store.js';

const KEY = 'piying2.guide.stage-v1';

export function guideShown() {
  try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
}

export function maybeShowStageGuide() {
  if (state.mode !== 'stage' || guideShown()) return false;
  if (document.getElementById('stage-guide')) return false;
  const scrim = document.createElement('div');
  scrim.id = 'stage-guide';
  scrim.className = 'guide-scrim';
  scrim.innerHTML =
    '<div class="guide-card">' +
    '<button class="guide-x" id="stage-guide-x" type="button" aria-label="关闭">×</button>' +
    '<b>台上的三根杆</b>' +
    '<p>戏班旧称：<b>主杆</b>叫「撑」，钉在颈后，管身段朝向；<b>左右手杆</b>叫「袖签」，管两袖动作。摸杆头绿柄就能演。</p>' +
    '<p>一手一根、指哪动哪；歪身超过阈值保持一会儿，影人会<b>翻面转身</b>（快捷键 F）。台侧那句「箭杆王」说的就是操主杆的掌线人。</p>' +
    '<p>演影阶段开摄像头后固定为：<b>掌心</b>平移整副，<b>拇指</b>驱撑（红），<b>食指</b>驱左袖签（青绿），<b>中指</b>驱右袖签（金黄）；无名指与小指不参与。三根杆长度固定，沿杆推拉和绕杆转动都算输入。幕上的金点与连线会告诉你这一拍谁在管哪根杆。</p>' +
    '<button class="tl-btn" id="stage-guide-ok" type="button">知道了，开演</button>' +
    '</div>';
  document.body.appendChild(scrim);
  const close = () => {
    scrim.remove();
    try { localStorage.setItem(KEY, '1'); } catch { /* 隐私模式：不弹第二次也别挡路 */ }
  };
  scrim.querySelector('#stage-guide-x').onclick = close;
  scrim.querySelector('#stage-guide-ok').onclick = close;
  return true;
}
