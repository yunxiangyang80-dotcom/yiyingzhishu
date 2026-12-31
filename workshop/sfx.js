// 锣鼓音效：WebAudio 现场合成，零素材零依赖。过拍点＝鼓（低鸣下滑），跟敲落拍＝锣（金属分音）。
// 默认关；关着时不建 AudioContext、不响任何东西，现场渲染与录制路径一行不碰。
// 段4 追加的 renderBeatsToBuffer 是独立的离线图（OfflineAudioContext），只读拍点表，不碰下面的现场状态。
let ctx = null, master = null, enabled = false, vol = 0.7;
const counts = { drum: 0, gong: 0 };

function ensure() {
  if (!ctx) {
    ctx = new AudioContext();
    master = ctx.createGain();
    master.gain.value = vol;
    master.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

export function setEnabled(on) { enabled = !!on; if (enabled) ensure(); }
export function isEnabled() { return enabled; }
export function setVolume(v) { vol = Math.max(0, Math.min(1, Number(v) || 0)); if (master) master.gain.value = vol; }
export function stats() { return { ...counts, enabled, state: ctx?.state ?? 'none' }; }
export function resetStats() { counts.drum = 0; counts.gong = 0; }

function noiseBurst(c, t, dur, cutoff, peak) {
  const n = Math.ceil(c.sampleRate * dur);
  const buf = c.createBuffer(1, n, c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
  const src = c.createBufferSource(); src.buffer = buf;
  const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = cutoff;
  const g = c.createGain(); g.gain.setValueAtTime(peak, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  src.connect(f).connect(g).connect(master); src.start(t);
}

export function drum() {
  if (!enabled) return;
  const c = ensure(); const t = c.currentTime;
  counts.drum++;
  const o = c.createOscillator(); o.type = 'sine';
  o.frequency.setValueAtTime(150, t);
  o.frequency.exponentialRampToValueAtTime(55, t + 0.18);
  const g = c.createGain();
  g.gain.setValueAtTime(0.9, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
  o.connect(g).connect(master); o.start(t); o.stop(t + 0.3);
  noiseBurst(c, t, 0.06, 900, 0.5);
}

export function gong() {
  if (!enabled) return;
  const c = ensure(); const t = c.currentTime;
  counts.gong++;
  for (const f of [380, 513, 679, 891, 1174]) {
    const o = c.createOscillator(); o.type = 'triangle';
    o.frequency.value = f * (1 + (Math.random() * 0.006 - 0.003));
    const g = c.createGain();
    g.gain.setValueAtTime(0.16, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 1.2);
    o.connect(g).connect(master); o.start(t); o.stop(t + 1.3);
  }
  noiseBurst(c, t, 0.05, 3200, 0.25);
}

export function bindControls(chk, slider, outEl) {
  chk.checked = false;
  chk.onchange = () => setEnabled(chk.checked);
  slider.oninput = () => { setVolume(slider.value / 100); outEl.textContent = slider.value; };
  setVolume(slider.value / 100);
}

// —— 段4：导出音轨 —— 拍点鼓点离线渲染成 AudioBuffer。
// 与现场 drum() 同一合成口径（正弦 150→55Hz 下滑 + 低通噪声击），但噪声用索引正弦伪随机（无 Math.random），
// 同一拍点表两次渲染逐样本相等，导出字节可复现。不读 enabled、不建现场 AudioContext。
export async function renderBeatsToBuffer(beatTimes, totalSec, sampleRate = 48000, volume = vol) {
  const len = Math.max(1, Math.ceil(totalSec * sampleRate));
  const oc = new OfflineAudioContext(1, len, sampleRate);
  const master = oc.createGain();
  master.gain.value = Math.max(0, Math.min(1, Number(volume) || 0));
  master.connect(oc.destination);
  for (const bt of beatTimes) {
    if (!(bt >= 0 && bt < totalSec)) continue;
    const t = Math.max(0, Math.min(bt, totalSec - 0.01));
    const o = oc.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(150, t);
    o.frequency.exponentialRampToValueAtTime(55, t + 0.18);
    const g = oc.createGain();
    g.gain.setValueAtTime(0.9, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
    o.connect(g).connect(master); o.start(t); o.stop(t + 0.3);
    const nd = Math.min(0.06, totalSec - t);
    const n = Math.ceil(sampleRate * nd);
    const buf = oc.createBuffer(1, n, sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.sin(i * 12.9898 + bt * 78.233) * (1 - i / n);
    const src = oc.createBufferSource(); src.buffer = buf;
    const f = oc.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 900;
    const ng = oc.createGain(); ng.gain.setValueAtTime(0.5, t); ng.gain.exponentialRampToValueAtTime(0.001, t + nd);
    src.connect(f).connect(ng).connect(master); src.start(t);
  }
  return await oc.startRendering();
}
