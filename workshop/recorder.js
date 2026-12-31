// 2.0 出片模块：WebCodecs + mp4-muxer 逐帧确定性重绘导出（机制移植自 1.0 exportVideo L4307-4374）。
// 无 WebCodecs 的浏览器自动降级到 recorder-live.js（captureStream + MediaRecorder 实时录制）。
// 段4：clip 带拍点且设备支持 AAC 时，用 sfx.renderBeatsToBuffer 离线渲染鼓点并追加音轨；不支持则静默出无声片。
// 画布是 SVG，出片前内联零件的 SVG 和位图，再序列化进编码画布。
// SVG-as-image 不加载外部资源，必须让序列化结果带全画面。

import { Muxer, ArrayBufferTarget } from './mp4-muxer.js';
import { renderBeatsToBuffer } from './sfx.js';

const assetCache = new Map();
// #28 的手势映射提示组也在名单里：它是给人看的辅助层，不进录制、不进导出。
// 模块 6 复核：#layer-rods 是「从皮件跨到手部区」的彩色辅助杆线＋操纵把手，#layer-edit 是布置关节/
// 摆杆时的编辑层——都属于操作台，不属于这场戏，出片与实时录制一律剥掉。
// PART K §7：#layer-scene-edit 是布景道具的编辑选框，同样只给人看，不进录制/回放/导出。
//   注意布景本体（#layer-scene-back 后景、#layer-scene-front 前景）与幕布底色（#layer-backdrop）
//   刻意留在这份名单之外——它们就是这场戏的画面，必须一起出片。
const OVERLAY_LAYERS = ['#layer-anchors', '#layer-selection', '#layer-snap', '#layer-stagebg', '#layer-curtain', '#layer-gesture', '#layer-rods', '#layer-edit', '#layer-scene-edit'];

async function loadAsset(href) {
  try {
    const response = await fetch(href);
    if (!response.ok) return null;
    const image = await response.blob();
    if (image.type === 'image/svg+xml' || /\.svg(?:[?#]|$)/i.test(href)) {
      const node = new DOMParser().parseFromString(await image.text(), 'image/svg+xml').documentElement;
      return node.localName === 'svg' ? node : null;
    }
    if (!image.type.startsWith('image/')) return null;
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(image);
    });
  } catch {
    return null;
  }
}

async function inlineAssets(svgClone) {
  for (const img of svgClone.querySelectorAll('image')) {
    const href = img.getAttribute('href');
    if (!href || href.startsWith('data:')) continue;
    if (!assetCache.has(href)) assetCache.set(href, loadAsset(href));
    const asset = await assetCache.get(href);
    if (!asset) continue;
    if (typeof asset === 'string') {
      img.setAttribute('href', asset);
      continue;
    }
    const node = document.importNode(asset, true);
    for (const k of ['x', 'y', 'width', 'height', 'transform']) {
      if (img.hasAttribute(k)) node.setAttribute(k, img.getAttribute(k));
    }
    node.setAttribute('preserveAspectRatio', 'none');
    img.replaceWith(node);
  }
}

// 当前画布状态 -> 2D canvas（导出与兜底录制共用）
export async function renderStageToCanvas(canvas) {
  const src = document.getElementById('canvas');
  const clone = src.cloneNode(true);
  for (const sel of OVERLAY_LAYERS) clone.querySelector(sel)?.replaceChildren();
  clone.querySelector('#p-weave')?.remove();  // 转场背景已剥掉，织纹图没有留在导出帧中的引用
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  // PART 01 §4：演影档把屏幕上的视野按影窗卡片比例撑开了（stageView），导出帧不跟着撑——
  // 正式舞台画面仍是那块 1920×1080 的 16:9 幕布，视频尺寸、回放取景、既有导出全部逐字不变。
  clone.setAttribute('viewBox', '0 0 1920 1080');
  clone.setAttribute('width', canvas.width);
  clone.setAttribute('height', canvas.height);
  await inlineAssets(clone);
  const blob = new Blob([new XMLSerializer().serializeToString(clone)], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => rej(new Error('舞台画面栅格化失败'));
      i.src = url;
    });
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  } finally {
    URL.revokeObjectURL(url);
  }
}

const sleep = ms => new Promise(res => setTimeout(res, ms));

// 降级路径：MediaRecorder 实时录（帧率不保证逐帧确定性，仅作兜底）
async function exportLive(canvas, timeline, { rate }) {
  const live = await import('./recorder-live.js');
  timeline.beginExport();
  try {
    const duration = timeline.info().duration;
    const info = live.start(canvas, { fps: rate });
    const length = Math.max(2, Math.round(duration * rate));
    for (let f = 0; f < length; f++) {
      timeline.renderFrame(f / (length - 1));
      await renderStageToCanvas(canvas);
      await sleep(1000 / rate);
    }
    const blob = await live.stop();
    return { blob, mode: 'webm-live-fallback', frames: length, rate, width: canvas.width, height: canvas.height, duration, info, audio: 'none' };
  } finally {
    timeline.endExport();
  }
}

export async function exportVideo(canvas, timeline, config = {}) {
  const { width = canvas.width || 1280, height = canvas.height || 720, rate = 30, audio: wantAudio = true } = config;
  if (width % 2 || height % 2) throw new Error('MP4 的宽高都必须是偶数。');
  if (!globalThis.VideoEncoder || !globalThis.VideoFrame) return exportLive(canvas, timeline, { width, height, rate });

  canvas.width = width;
  canvas.height = height;
  timeline.beginExport();
  let encoder, encoderA;
  try {
    const duration = timeline.info().duration;
    const length = Math.max(2, Math.round(duration * rate));
    // 音轨口径：有拍点 + 设备支持 AAC 才挂；其余一律静默片（不降级到实时录制）
    const beats = (timeline.getClip && timeline.getClip().beats) || [];
    let audio = 'none', audioBuf = null;
    if (wantAudio && beats.length) {
      const acfg = { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 1, bitrate: 128000 };
      if (globalThis.AudioEncoder && globalThis.AudioData && (await AudioEncoder.isConfigSupported(acfg)).supported) {
        audioBuf = await renderBeatsToBuffer(beats, duration);
        audio = 'aac';
      } else audio = 'unsupported';
    }
    const bitrate = Math.max(1_500_000, Math.min(36_000_000, Math.round(width * height * rate * 0.16)));
    const level = width <= 1920 && height <= 1920 && width * height * rate <= 62_208_000 ? '28' : '34';
    const cfg = {
      codec: 'avc1.4200' + level,
      width, height, bitrate,
      framerate: rate,
      avc: { format: 'avc' },
      latencyMode: 'quality',
    };
    if (!(await VideoEncoder.isConfigSupported(cfg)).supported) {
      throw new Error(`当前设备无法以 ${width}x${height}@${rate}fps 编码 H.264，请降低分辨率或帧率。`);
    }
    const muxer = new Muxer({
      target: new ArrayBufferTarget(),
      video: { codec: 'avc', width, height, frameRate: rate },
      ...(audioBuf ? { audio: { codec: 'aac', sampleRate: 48000, numberOfChannels: 1 } } : null),
      fastStart: 'in-memory',
    });
    let failure;
    encoder = new VideoEncoder({
      output(chunk, meta) { try { muxer.addVideoChunk(chunk, meta); } catch (e) { failure = e; } },
      error(e) { failure = e; },
    });
    encoder.configure(cfg);
    if (audioBuf) {
      encoderA = new AudioEncoder({
        output(chunk, meta) { try { muxer.addAudioChunk(chunk, meta); } catch (e) { failure = e; } },
        error(e) { failure = e; },
      });
      encoderA.configure({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 1, bitrate: 128000 });
    }
    for (let f = 0; f < length; f++) {
      if (failure) throw failure;
      timeline.renderFrame(f / (length - 1));
      await renderStageToCanvas(canvas);
      const timestamp = Math.round(f * 1e6 / rate);
      const vf = new VideoFrame(canvas, {
        timestamp,
        duration: Math.round((f + 1) * 1e6 / rate) - timestamp,
      });
      try {
        encoder.encode(vf, { keyFrame: f === 0 || f % (rate * 2) === 0 });
      } finally {
        vf.close();
      }
      if (encoder.encodeQueueSize >= 8) await encoder.flush();   // 编码器自身背压，不用 setTimeout
    }
    await encoder.flush();
    if (failure) throw failure;
    if (encoderA) {
      const ch = audioBuf.getChannelData(0);
      for (let off = 0; off < ch.length; off += 1024) {
        const plane = new Float32Array(ch.subarray(off, Math.min(off + 1024, ch.length)));
        const ad = new AudioData({
          format: 'f32-planar', sampleRate: 48000,
          numberOfFrames: plane.length, numberOfChannels: 1,
          timestamp: Math.round(off / 48000 * 1e6),
          data: plane,
        });
        try {
          encoderA.encode(ad);
        } finally {
          ad.close();
        }
        if (encoderA.encodeQueueSize >= 8) await encoderA.flush();
      }
      await encoderA.flush();
      if (failure) throw failure;
    }
    muxer.finalize();
    const blob = new Blob([muxer.target.buffer], { type: 'video/mp4' });
    return { blob, mode: 'mp4-webcodecs', frames: length, rate, width, height, duration, bitrate, codec: cfg.codec, audio };
  } finally {
    if (encoder && encoder.state !== 'closed') encoder.close();
    if (encoderA && encoderA.state !== 'closed') encoderA.close();
    timeline.endExport();
  }
}

export { saveBlob } from './recorder-live.js';
