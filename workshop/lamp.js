// 灯影氛围（#24）：灯苗随拍呼吸 + 动件淡残影。默认关；关上渲染树零新增（layer 直接不在）。
// 相位只由格时钟与拍点表推导（与气口 flowOffset 同一把尺，timeline.moodBeats）：
// 现场/回放/出片同一格号同一画面。画在 #canvas 的 #layer-lampfx——不进 recorder 的
// OVERLAY_LAYERS 清除名单，随整幅 SVG 序列化自动进导出。
import { simTime, moodBeats, pastPose } from './timeline.js';

const NS = 'http://www.w3.org/2000/svg';
const GHOSTS = [{ dt: 0.1, alpha: 0.2 }, { dt: 0.2, alpha: 0.1 }];
const GHOST_MIN_MOVE = 8;            // 位移不足不铺影：静置呼吸=零重影，画面与关氛围逐像素同

let on = false;

export function setLampFX(v) { on = !!v; if (!on) killLayer(); }
export function isLampFXOn() { return on; }

function killLayer() {
  const svg = document.getElementById('canvas');
  svg && svg.querySelector('#layer-lampfx')?.remove();
  svg && svg.querySelector('#lampfx-grad')?.remove();   // 辉光渐变也在关后抹掉：渲染树逐字回基线
}

// 灯斑亮度：慢正弦呼吸 + 每个拍点后 0.16s 指数衰减的挑灯；纯函数，无 Math.random
export function glowOpacity(t, beats) {
  let k = 0.05 + 0.02 * Math.sin(t * 1.7);
  for (const b of beats) {
    const age = t - b;
    if (age >= 0 && age < 1.2) k += 0.08 * Math.exp(-age / 0.16);
  }
  return Math.min(0.18, Math.max(0, +k.toFixed(4)));
}

export function renderLampFX(drawn) {
  const svg = document.getElementById('canvas');
  if (!svg) return;
  if (!on) { killLayer(); return; }
  let layer = svg.querySelector('#layer-lampfx');
  if (!layer) {
    const pieceLayer = svg.querySelector('#layer-pieces');
    if (!pieceLayer) return;
    layer = document.createElementNS(NS, 'g');
    layer.id = 'layer-lampfx';
    layer.setAttribute('pointer-events', 'none');
    svg.insertBefore(layer, pieceLayer);
  }
  const t = simTime(), beats = moodBeats();
  let glow = layer.querySelector('rect');
  if (!glow) {
    let defs = svg.querySelector('defs');
    if (!defs) { defs = document.createElementNS(NS, 'defs'); svg.insertBefore(defs, svg.firstChild); }
    if (!defs.querySelector('#lampfx-grad')) {
      const grad = document.createElementNS(NS, 'radialGradient');
      grad.id = 'lampfx-grad';
      for (const [off, op] of [['0%', '0.9'], ['55%', '0.3'], ['100%', '0']]) {
        const s = document.createElementNS(NS, 'stop');
        // 幕布改成暖白底色后，奶黄灯斑（#ffe9b0）在接近纯白的底上通道差不足 3，等于看不见：
        // 灯苗取更饱和的琥珀，让「灯影」在白幕上靠色相而非提亮显形，导出栅格化也才吃得下这层。
        s.setAttribute('offset', off); s.setAttribute('stop-color', '#e08a28'); s.setAttribute('stop-opacity', op);
        grad.appendChild(s);
      }
      defs.appendChild(grad);
    }
    glow = document.createElementNS(NS, 'rect');
    glow.setAttribute('x', 0); glow.setAttribute('y', 0);
    glow.setAttribute('width', '100%'); glow.setAttribute('height', '100%');
    glow.setAttribute('fill', 'url(#lampfx-grad)');
    glow.setAttribute('pointer-events', 'none');
    layer.insertBefore(glow, layer.firstChild);
  }
  glow.setAttribute('opacity', glowOpacity(t, beats));
  layer.querySelectorAll('.lampfx-ghost').forEach(n => n.remove());
  for (const g of GHOSTS) {                              // 残影只从 clip 键帧倒查：确定性相位，同 flowOffset 路子
    const pose = pastPose(t - g.dt);
    if (!pose) continue;
    for (const ov of pose.entities) {
      const v = drawn.get(ov.id);
      if (!v || Math.hypot(v.x - ov.x, v.y - ov.y) < GHOST_MIN_MOVE) continue;
      const node = document.createElementNS(NS, 'g');
      node.classList.add('lampfx-ghost');
      node.setAttribute('transform', `translate(${ov.x} ${ov.y})${ov.flip === -1 ? ' scale(-1 1)' : ''} rotate(${ov.rot ?? 0})`);
      node.setAttribute('opacity', g.alpha);
      const img = v.src
        ? (() => { const i = document.createElementNS(NS, 'image'); i.setAttribute('href', v.src); return i; })()
        : (() => { const r = document.createElementNS(NS, 'rect'); r.setAttribute('fill', v.fill ?? '#000'); return r; })();
      img.setAttribute('x', -v.w / 2); img.setAttribute('y', -v.h / 2);
      img.setAttribute('width', v.w); img.setAttribute('height', v.h);
      img.setAttribute('preserveAspectRatio', 'none');
      if (v.mirrored) img.setAttribute('transform', 'scale(-1 1)');
      node.appendChild(img);
      layer.appendChild(node);
    }
  }
}
