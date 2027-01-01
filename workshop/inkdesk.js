import { makeSet, motifURL, sheet, unpack } from './inkset.js?v=1f5bb7aa31aa';
import * as cards from './card.js?v=1f5bb7aa31aa';

export function inkDesk(ui, presets, makers, archive, refresh, say) {
  const { char, title, author, preview, bgs, make } = ui;
  const labels = ['正面','背面','卡套','三联图'];
  const options = cards.CARD_BGS.filter(b => b.pattern);
  const known = id => options.some(o => o.id === id);
  let pulled = false, reverse = false, backlit = false;
  let bg = 'red', motif = 'red', mode = 3, current, version = 0, timer, saving = false;
  try {
    const saved = localStorage.getItem('piying2.cardBg');
    if (known(saved)) bg = motif = saved;
  } catch {}
  const button = (name, action) => {
    const el = document.createElement('button');
    el.type = 'button'; el.textContent = name; el.onclick = action;
    return el;
  };
  function swatches() {
    bgs.replaceChildren(...options.map(o => {
      const el = button(o.name, () => {
        bg = o.id;
        try { localStorage.setItem('piying2.cardBg',bg); } catch {}
        swatches(); queue();
      });
      el.dataset.cardBg = o.id;
      
      el.setAttribute('aria-pressed',bg===o.id);
      return el;
    }));
    document.querySelector('#card-motifs').replaceChildren(...options.map((o,i) => {
      const el = button('', () => { motif = o.id; swatches(); queue(); });
      el.style.backgroundImage = 'url(' + motifURL(o.id) + ')';
      el.setAttribute('aria-pressed',motif===o.id);
      el.setAttribute('aria-label',['朱红团花','暖金团花','青绿花纹'][i]);
      return el;
    }));
  }
  function choices(prefer) {
    const items = archive.listCharacters();
    const names = [...new Set([...items,...presets].map(c=>c.name))];
    const previous = char.value;
    char.replaceChildren(...names.map(name => new Option(name,name)));
    char.value = names.includes(prefer) ? prefer : names.includes(previous) ? previous : names[0];
    if (!title.value || prefer || title.value===previous) title.value = char.value;
    const strip = document.getElementById('card-portraits');
    const scroll = strip.scrollTop;
    strip.replaceChildren(...names.map(name => {
      const el = button(name, () => { char.value = name; char.onchange(); });
      el.title = name; el.setAttribute('aria-pressed',char.value===name);
      const img = new Image(); img.alt = '';
      const model = archive.getCharacterModel(name);
      if (model) cards.thumbFor(model).then(src => { if (src) img.src = src; });
      else img.src = presets.find(p=>p.name===name).thumbnail;
      el.prepend(img);
      return el;
    }));
    strip.scrollTop = scroll;
  }
  const download = document.getElementById('ink-download');
  function playWith(parts, deck, controls) {
    deck.classList.add('ink-play');
    const stack = document.createElement('div');
    stack.className = 'ink-stack';
    const paper = button('', () => {
      if (ignoreClick) return;
      if (!pulled) setPulled(true);
      else flipCard();
    });
    paper.className = 'ink-paper';
    paper.append(parts[0],parts[1]);
    const sleeve = document.createElement('div');
    sleeve.className = 'ink-sleeve';
    sleeve.append(parts[2]);
    stack.append(paper,sleeve);
    deck.append(stack);
    const pull = button('', () => setPulled(!pulled));
    const flip = button('翻面', flipCard);
    const light = button('对光看', () => { backlit = !backlit; update(); });
    controls.append(pull, flip, light);

    function update() {
      stack.classList.toggle('is-out',pulled);
      stack.classList.toggle('is-reversed',reverse);
      stack.classList.toggle('is-lit',backlit);
      paper.setAttribute('aria-label',pulled ? '翻面' : '抽出影笺');
      pull.textContent = pulled ? '装回卡套' : '抽出影笺';
      flip.disabled = light.disabled = !pulled;
      light.setAttribute('aria-pressed',backlit);
    }
    function flipCard() {
      if (!pulled) return;
      reverse = !reverse;
      update();
    }
    function setPulled(value) {
      pulled = value;
      if (!value) backlit = reverse = false;
      update();
      if (value) landLight(.52,.38);
    }
    function landLight(x,y) {
      paper.style.setProperty('--ink-x', x*100+'%');
      paper.style.setProperty('--ink-y', y*100+'%');
    }
    let drag, ignoreClick = false;
    paper.onpointerdown = event => {
      if (!event.isPrimary || event.button!==0) return;
      ignoreClick = false;
      drag = { id:event.pointerId, y:event.clientY };
      paper.setPointerCapture(event.pointerId);
    };
    paper.onpointermove = event => {
      if (backlit) {
        const rect = paper.getBoundingClientRect();
        landLight((event.clientX-rect.left)/rect.width,(event.clientY-rect.top)/rect.height);
      }
      if (drag?.id!==event.pointerId) return;
      const dy = event.clientY-drag.y;
      if (Math.abs(dy)<8) return;
      ignoreClick = true;
      const travel = Math.min(115,stack.clientHeight*.49);
      const offset = pulled ? Math.max(0,Math.min(travel,dy)) : Math.min(0,Math.max(-travel,dy));
      stack.classList.add('is-dragging');
      stack.style.setProperty('--pull-offset',offset+'px');
    };
    const finish = event => {
      if (drag?.id!==event.pointerId) return;
      const dy = event.clientY-drag.y;
      drag = null;
      stack.classList.remove('is-dragging');
      stack.style.removeProperty('--pull-offset');
      if (event.type==='pointerup' && Math.abs(dy)>36) setPulled(dy<0);
      if (ignoreClick) setTimeout(()=> { ignoreClick = false; },0);
    };
    paper.onpointerup = paper.onpointercancel = paper.onlostpointercapture = finish;
    landLight(.52,.38);
    update();
  }
  function paint() {
    const {parts, url, saved} = current;
    preview.hidden = false;
    preview.inert = false;
    const deck = document.createElement('div');
    deck.className = 'ink-deck';
    const controls = document.createElement('div');
    controls.className = 'ink-views ink-actions';
    if (parts && mode===4) playWith(parts,deck,controls);
    else if (parts) {
      parts.forEach((c,i) => {
        if (mode!==3 && i!==mode) return;
        const el = button('', () => { mode = mode===3 ? i : 3; paint(); });
        el.setAttribute('aria-label',mode===3 ? '放大'+labels[i] : '返回三联图');
        if (i===2) {
          const inside = document.createElement('canvas');
          inside.width=c.width; inside.height=c.height;
          inside.getContext('2d').drawImage(parts[0],0,0);
          el.append(inside);
        }
        el.append(c); deck.append(el);
      });
    } else {
      const img = new Image(); img.src=url; img.alt=current.title; deck.append(img);
    }
    const views = document.createElement('div'); views.className='ink-views';
    if (parts) for (const i of [3,0,1,2,4]) {
      const el = button(labels[i] || '把玩影笺',()=>{ mode=i; paint(); });
      el.setAttribute('aria-pressed',mode===i); views.append(el);
    }
    preview.replaceChildren(deck,views,controls);
    make.textContent = saved ? '已收藏' : '收藏影笺';
    make.disabled = !!saved || saving;
    download.disabled = false;
    download.textContent = '下载'+(parts ? (labels[mode] || '三联图') : '原图')+' PNG';
    download.title = parts && mode===2 ? '单独下载卡套' : '下载高清图片';
  }
  function queue(delay=0) {
    const token = ++version;
    clearTimeout(timer);
    make.disabled = download.disabled = true;
    preview.inert = true;
    say('');
    timer = setTimeout(async () => {
      const name = char.value;
      const model = archive.getCharacterModel(name) || makers.get(name)?.();
      const draft = {character:model, title:title.value.trim()||name, author:author.value.trim(),bg,motif};
      try {
        draft.parts = await makeSet(model,draft.title,draft.author,bg,motif);
        if (version!==token) return;
        if (current?.url) URL.revokeObjectURL(current.url);
        current = draft; paint();
      } catch {
        if (version===token) { preview.replaceChildren(); say('影人或纹样没有加载成功，请重新选择影人。'); }
      }
    },delay);
  }
  char.onchange = () => { choices(char.value); queue(); };
  title.oninput = author.oninput = () => queue(180);
  make.onclick = async () => {
    if (!current || current.saved || saving) return;
    const item = current;
    saving = make.disabled = true;
    try {
      const result = await cards.putCard(sheet(item.parts),item);
      if (!result.ok) { say(result.error); return; }
      item.saved = result.card.id;
      refresh(); say('已收藏「'+item.title+'」');
    } finally {
      saving = false;
      if (current===item) { make.disabled = !!item.saved; if (item.saved) make.textContent='已收藏'; }
    }
  };
  download.onclick = () => {
    const {parts,title,url} = current;
    if (!parts) {
      const a = document.createElement('a'); a.href=url; a.download=title+'.png'; a.click(); return;
    }
    cards.downloadCanvas(mode>=3 ? sheet(parts,true) : parts[mode],title+'-'+(labels[mode] || '三联图'));
  };
  async function view(row) {
    const token = ++version; clearTimeout(timer);
    const url = await cards.cardBlobURL(row.id);
    if (!url) { say('这张收藏的图片无法读取'); return; }
    try {
      const parts = row.setVersion ? await unpack(url) : null;
      if (token!==version) return;
      if (current?.url) URL.revokeObjectURL(current.url);
      current = { ...row, saved:row.id, parts, url:parts ? null : url };
      if (parts) URL.revokeObjectURL(url);
      choices(row.charName); title.value=row.title; author.value=row.author || '';
      if (known(row.bg)) bg=row.bg;
      motif=known(row.motif) ? row.motif : bg;
      mode=3; pulled=reverse=backlit=false; swatches(); paint();
      say(char.value===row.charName ? '已打开收藏。调整后可另存一份。' : '原影人已不在列表中，编辑将使用当前所选影人。');
      preview.scrollIntoView({block:'nearest'});
    } catch { say('无法打开这张影笺'); }
  }
  function open(name) {
    choices(name); swatches();
    if (name || !current || !current.saved) { mode=3; queue(); }
  }
  async function downloadSet(row) {
    const url = await cards.cardBlobURL(row.id);
    if (!url) { say('这张收藏的图片无法读取'); return; }
    try { await cards.downloadCanvas(sheet(await unpack(url),true),row.title+'-三联图'); }
    finally { URL.revokeObjectURL(url); }
  }
  return {open,view,downloadSet,remove(id){ if(current?.saved===id) { current=null; queue(); } }};
}
