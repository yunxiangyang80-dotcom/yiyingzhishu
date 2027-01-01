// 三联影笺。整套共用一张透明 PNG 保存，不依赖日后仍存在的角色或预设。
import { CARD_BGS, characterThumb } from './card.js?v=1f5bb7aa31aa';

const W = 1080, H = 2268, gap = 96;
const colors = { red: '#D03824', yellow: '#F0BE4B', teal: '#55A595' };
const motifs = { red: 'medallion-red', yellow: 'medallion-gold', teal: 'trefoil-teal' };
export const motifURL = id => 'assets/brand/pattern/motif-' + motifs[id] + '.png';
const paper = '#fff8e6';
function canvas(w = W, h = H) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}
async function image(url) {
  const im = new Image();
  im.src = url;
  await im.decode();
  return im;
}

// 裁去缩略图外围空白，保留角色内部白色和半透明像素。
let lastModel, portrait;
function figure(model) {
  const key = JSON.stringify(model.parts);
  if (key === lastModel) return portrait;
  lastModel = key;
  portrait = (async () => {
    const im = await image(await characterThumb(model, 1400));
    const c = canvas(im.width, im.height), ctx = c.getContext('2d');
    ctx.drawImage(im, 0, 0);
    const pixels = ctx.getImageData(0, 0, im.width, im.height).data;
    let left = im.width, right = 0, top = im.height, bottom = 0;
    for (let i = 3; i < pixels.length; i += 4) {
      if (!pixels[i]) continue;
      const n = i >> 2, x = n % im.width, y = Math.floor(n / im.width);
      left = Math.min(left,x); right = Math.max(right,x);
      top = Math.min(top,y); bottom = Math.max(bottom,y);
    }
    if (left > right) throw Error('空白影人');
    const crop = canvas(right-left+1, bottom-top+1);
    crop.getContext('2d').drawImage(c,-left,-top);
    return crop;
  })().catch(e => { lastModel = null; throw e; });
  return portrait;
}
function place(ctx, im, x, y, w, h, angle = 0, flip = false) {
  const iw = im.naturalWidth || im.width, ih = im.naturalHeight || im.height;
  const k = Math.min(w/iw, h/ih);
  ctx.save();
  ctx.translate(x,y); ctx.rotate(angle); ctx.scale(flip ? -k : k,k);
  ctx.drawImage(im,-iw/2,-ih/2,iw,ih);
  ctx.restore();
}
function print(ctx, value, x, y, size, max, color = '#b93920') {
  ctx.fillStyle = color;
  ctx.font = 'bold ' + size + 'px "Microsoft YaHei",sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(value,x,y,max);
}

export async function makeSet(model, title, author, bg, motif) {
  const [ip, logo, mark, pattern] = await Promise.all([
    figure(model), image('assets/brand/logo.svg'), image(motifURL(motif)),
    image(CARD_BGS.find(b => b.id === motif).pattern)
  ]);
  const now = new Date(), year = String(now.getFullYear());
  const front = canvas(), back = canvas(), sleeve = canvas();
  const a = front.getContext('2d'), b = back.getContext('2d'), s = sleeve.getContext('2d');
  for (const ctx of [a,b]) { ctx.fillStyle = paper; ctx.fillRect(0,0,W,H); }
  place(a,logo,540,105,327,90);
  const wide = ip.width/ip.height > 1.18;
  const poses = wide ? [[680,455,-.14],[391,920,.09],[677,1390,.14],[384,1858,-.12]]
                     : [[712,505,.13],[349,995,-.1],[714,1495,.08],[333,1880,-.12]];
  for (const [i,[x,y,r]] of poses.entries()) {
    place(a,ip,x,y,wide ? 660 : 506,wide ? 455 : (i===3 ? 485 : 590),r,i%2===1);
  }
  place(a,mark,179,423,121,121);
  place(a,mark,894,1930,128,128);
  print(a,year,885,958,74,187);
  print(a,year,181,1469,74,187);
  print(a,title,540,2193,56,900);
  b.globalAlpha = .115;
  const h = Math.round(W * pattern.height / pattern.width);
  for (let y=0;y<H;y+=h) b.drawImage(pattern,0,y,W,h);
  b.globalAlpha = 1;
  b.fillStyle = paper; b.fillRect(0,1820,W,H-1820);
  place(b,ip,166,2006,244,238,0);
  place(b,ip,914,2006,244,238,0,true);
  place(b,logo,540,1986,357,95);
  print(b,author || title,540,2119,46,514,'#724430');
  print(b,now.toLocaleDateString('zh-CN'),540,2203,42,668,'#835543');

  s.fillStyle = colors[bg]; s.fillRect(0,0,W,H);
  // 卡套以原始纹样放大、裁切和叠印。
  const x = wide ? 669 : 690, y = wide ? 1390 : 1495;
  s.globalCompositeOperation = 'multiply';
  for (const [cx,cy,d] of [[85,28,600],[1010,y-522,553],[x,y,676],[98,2038,612]]) {
    place(s,mark,cx,cy,d,d);
  }
  s.globalCompositeOperation = 'source-over';
  place(s,logo,844,126,316,90);
  return [front,back,sleeve];
}

export function sheet(parts, display = false) {
  const c = canvas(3*W+4*gap,H+2*gap), ctx = c.getContext('2d');
  if (display) { ctx.fillStyle = '#f1e7d6'; ctx.fillRect(0,0,c.width,c.height); }
  parts.forEach((part,i) => {
    const x = gap+i*(W+gap);
    if (display && i===2) ctx.drawImage(parts[0],x,gap);
    ctx.drawImage(part,x,gap);
  });
  return c;
}

export async function unpack(url) {
  const im = await image(url);
  return [0,1,2].map(i => {
    const c = canvas();
    c.getContext('2d').drawImage(im,-gap-i*(W+gap),-gap);
    return c;
  });
}
