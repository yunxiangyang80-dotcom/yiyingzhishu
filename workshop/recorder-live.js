// 兜底录屏：captureStream + MediaRecorder 实时录制（webm）。
// 从融合任务版 recorder.js 原样迁出；浏览器没有 WebCodecs 时由 recorder.js 自动降级到这里。

let session = null;

const CANDIDATES = [
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
];

export function start(canvas, config = {}) {
  if (session) throw new Error('recording already in progress');
  const { fps = 30, bitrate = 8_000_000, mimeType } = config;
  if (typeof canvas?.captureStream !== 'function' || typeof MediaRecorder === 'undefined') {
    throw new Error('当前环境不支持 captureStream / MediaRecorder');
  }
  const type = mimeType ?? CANDIDATES.find(t => MediaRecorder.isTypeSupported(t));
  if (!type) throw new Error('当前浏览器不支持任何 webm 编码');
  const stream = canvas.captureStream(fps);
  const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: bitrate });
  const chunks = [];
  rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
  const done = new Promise(resolve => {
    rec.onstop = () => resolve(new Blob(chunks, { type }));
  });
  rec.start(1000);
  session = { rec, stream, done };
  return { mimeType: type, fps, bitrate };
}

export async function stop() {
  if (!session) throw new Error('not recording');
  const { rec, stream, done } = session;
  session = null;
  rec.requestData();
  rec.stop();
  for (const t of stream.getTracks()) t.stop();
  return done;
}

export function isRecording() {
  return !!session;
}

// 1.0 download() 的等价物：Blob -> 本地保存
export function saveBlob(blob, filename = 'piying-recording.webm') {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
