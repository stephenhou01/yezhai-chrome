export const LIMIT = 16000;
const noAccess = '请在普通网页上点一下工具栏的页摘图标，授权读取当前页。';

async function current() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!/^https?:\/\//.test(tab?.url)) throw Error(noAccess);
  return tab;
}

async function run(tab, func, args = [LIMIT]) {
  let results;
  try {
    results = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func, args });
  } catch {
    throw Error(noAccess);
  }
  const active = await current();
  if (active.id !== tab.id || active.url !== tab.url) throw Error('页面已切换，请重新选取。');
  return results[0]?.result;
}

export async function getQuote() {
  const tab = await current();
  const text = await run(tab, max => {
    if (document.activeElement?.matches('input,textarea,[contenteditable]')) return '';
    return getSelection()?.toString().trim().slice(0, max);
  });
  if (!text) throw Error('先在网页中选中文字，或选中后右键选择「用页摘提问」。');
  return { type: 'quote', text, title: tab.title, url: tab.url };
}

export function shareURL(raw) {
  const url = new URL(raw);
  url.username = url.password = '';
  const sensitive = /^(?:access_token|id_token|refresh_token|token|auth|password|secret|signature|api[_-]?key|session(?:id)?|code|x-amz-signature)$/i;
  for (const name of [...url.searchParams.keys()]) if (sensitive.test(name)) url.searchParams.delete(name);
  if (url.hash.includes('=')) url.hash = '';
  return url.href;
}

export async function getPage() {
  const tab = await current();
  return { type: 'page', title: tab.title, url: shareURL(tab.url), tabId: tab.id };
}

export async function pageText(page) {
  const tab = await current();
  if (tab.id !== page.tabId || shareURL(tab.url) !== page.url) throw Error('正文与网址不匹配，请重新选择当前页。');
  const text = await run(tab, max => {
    const root = document.querySelector('article,main,[role="main"]') || document.body;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let out = '';
    while (walker.nextNode() && out.length < max) {
      const el = walker.currentNode.parentElement;
      const value = walker.currentNode.textContent.trim();
      if (!value || !el || el.closest('nav,footer,script,style,noscript,textarea,form,[hidden],[aria-hidden="true"],[contenteditable]')) continue;
      if (!el.getClientRects().length || getComputedStyle(el).visibility !== 'visible') continue;
      out += value + '\n';
    }
    return out.trim().slice(0, max);
  });
  if (!text) throw Error('未找到可读正文，可以改用截图或只发网址。');
  return text;
}

// Runs in the active tab's isolated world. Only viewport coordinates leave the page.
function regionPicker(key) {
  return new Promise(resolve => {
    const host = document.createElement('div');
    host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;';
    const root = host.attachShadow({mode:'closed'});
    const layer = document.createElement('div');
    layer.style.cssText = 'position:fixed;inset:0;cursor:crosshair;touch-action:none;user-select:none;background:#10272b55;overflow:hidden';
    const tip = document.createElement('div');
    tip.textContent = '单击截取元素 · 拖动框选 · ↑ ↓ 切换层级 · Esc 取消';
    tip.style.cssText = 'position:absolute;left:50%;top:16px;transform:translateX(-50%);background:#124741;color:white;font:13px/1.6 system-ui;padding:8px 14px;border-radius:10px;box-shadow:0 4px 18px #10272b29;width:max-content;max-width:85vw;text-align:center;pointer-events:none';
    const box = document.createElement('div');
    box.style.cssText = 'display:none;position:absolute;outline:2px solid #29e6ba;box-shadow:0 0 0 200vmax #10272b66;pointer-events:none';
    const badge = document.createElement('div');
    badge.style.cssText = 'position:absolute;background:#11685f;color:white;padding:3px 7px;font:12px/18px system-ui;border-radius:5px;pointer-events:none;display:none';
    layer.append(box,badge,tip);
    root.append(layer);
    document.documentElement.append(host);
    const events = new AbortController();
    const listen = (name, fn) => window.addEventListener(name, fn, {capture:true,signal:events.signal,passive:false});
    const cancel = () => finish(null);
    globalThis[key] = {cancel, changeLevel};
    const timer = setTimeout(cancel, 60000);
    function finish(rect) {
      if (events.signal.aborted) return;
      clearTimeout(timer);
      events.abort();
      delete globalThis[key];
      host.remove();
      if (!rect) return resolve(null);
      // Paint once without the highlight before captureVisibleTab reads the screen.
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(rect)));
    }
    let start, hit, level = 0;
    let targets = [];
    function bounds(x1,y1,x2,y2) {
      const left = Math.max(0,Math.floor(Math.min(x1,x2)));
      const top = Math.max(0,Math.floor(Math.min(y1,y2)));
      const width = Math.min(innerWidth,Math.ceil(Math.max(x1,x2))) - left;
      const height = Math.min(innerHeight,Math.ceil(Math.max(y1,y2))) - top;
      return {left,top,width,height,vw:innerWidth,vh:innerHeight};
    }
    function elementRect(node) {
      if (!node?.isConnected) return null;
      const {left,top,right,bottom} = node.getBoundingClientRect();
      const rect = bounds(left,top,right,bottom);
      return rect.width>0 && rect.height>0 ? {...rect,element:true} : null;
    }
    function findTarget(e) {
      let node = document.elementsFromPoint(e.clientX,e.clientY).find(el=>el!==host);
      while (node?.shadowRoot) {
        const child = node.shadowRoot.elementFromPoint(e.clientX,e.clientY);
        if (!child || child===node || child.getRootNode()!==node.shadowRoot) break;
        node = child;
      }
      if (node===hit) return;
      hit=node;
      level=0;
      targets=[];
      let last;
      while (node && node!==document.documentElement) {
        const r=elementRect(node);
        if (r && (!last || ['left','top','width','height'].some(k=>r[k]!==last[k]))) {
          targets.push(node);
          last=r;
        }
        node=node.parentElement || node.getRootNode().host;
      }
    }
    function draw(r,tag) {
      layer.style.background=r?'transparent':'#10272b55';
      box.style.display=badge.style.display=r?'block':'none';
      if (!r) return;
      Object.assign(box.style,{left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px'});
      badge.textContent=(tag ? tag+' · ' : '')+r.width+' × '+r.height;
      badge.style.left=Math.max(4,Math.min(r.left,innerWidth-badge.offsetWidth-6))+'px';
      badge.style.top=(r.top>=32?r.top-30:Math.min(innerHeight-28,r.top+r.height+6))+'px';
    }
    function preview() {
      const node=targets[level];
      draw(elementRect(node),node?.localName);
    }
    function drag(e) {
      return Math.max(Math.abs(e.clientX-start.x),Math.abs(e.clientY-start.y))>=5;
    }
    function changeLevel(direction) {
      if (start || !targets.length) return;
      level=Math.max(0,Math.min(targets.length-1,level+direction));
      preview();
    }
    listen('keydown', e => {
      if (!e.isTrusted || !['Escape','ArrowUp','ArrowDown'].includes(e.key)) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.key==='Escape') return cancel();
      changeLevel(e.key==='ArrowUp'?1:-1);
    });
    listen('wheel',e=>e.preventDefault());
    listen('resize',cancel);
    listen('pointercancel',cancel);
    listen('pagehide',cancel);
    listen('visibilitychange',()=>{if(document.hidden)cancel()});
    listen('pointerdown', e => {
      if (!e.isTrusted || e.target!==host || !e.isPrimary) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.button!==0) return cancel();
      findTarget(e);
      start={x:e.clientX,y:e.clientY,id:e.pointerId};
      layer.setPointerCapture(e.pointerId);
      tip.hidden=true;
      preview();
    });
    listen('pointermove', e => {
      if (!e.isTrusted || !e.isPrimary) return;
      e.stopImmediatePropagation();
      if (!start) {
        tip.style.top=e.clientY<80?'auto':'16px';
        tip.style.bottom=e.clientY<80?'16px':'auto';
        findTarget(e);
      } else if (drag(e)) {
        draw(bounds(start.x,start.y,e.clientX,e.clientY));
        return;
      }
      preview();
    });
    listen('pointerup', e => {
      if (!start || !e.isTrusted || e.pointerId!==start.id) return;
      e.stopImmediatePropagation(); e.preventDefault();
      if (!drag(e)) return finish(elementRect(targets[level]));
      const r=bounds(start.x,start.y,e.clientX,e.clientY);
      finish(r.width>=5 && r.height>=5 ? r : null);
    });
  });
}

// Re-encode locally, discarding file metadata and staying below the hosted request limit.
function imageData(image, x, y, width, height) {
  const canvas=document.createElement('canvas');
  const scale=Math.min(1,2048/Math.max(width,height));
  canvas.width=Math.max(1,Math.round(width*scale));
  canvas.height=Math.max(1,Math.round(height*scale));
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#fff';
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(image,x,y,width,height,0,0,canvas.width,canvas.height);
  for (const quality of [null,.92,.8,.65]) {
    const data=quality===null ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg',quality);
    if (data.startsWith('data:image/') && data.length<=3200000) return data;
  }
  throw Error('图片较大，请缩小范围后再试。');
}

export async function pastedImage(file) {
  if (file.size>32*1024*1024) throw Error('图片超过 32 MB，请缩小后粘贴。');
  let bitmap;
  try { bitmap=await createImageBitmap(file); }
  catch { throw Error('无法读取图片，请复制 PNG 或 JPEG 图片后重试。'); }
  try { return {type:'shot',kind:'paste',image:imageData(bitmap,0,0,bitmap.width,bitmap.height)}; }
  finally { bitmap.close(); }
}

export async function getShot(signal) {
  const tab=await current();
  const key='yezhaiPicker'+crypto.randomUUID();
  // Hovering the page can leave keyboard focus in the side panel.
  const control=direction=>chrome.scripting.executeScript({
    target:{tabId:tab.id},args:[key,direction],
    func:(id,delta)=>delta?globalThis[id]?.changeLevel(delta):globalThis[id]?.cancel()
  }).catch(()=>{});
  const cancel=()=>control(0);
  const arrows=e=>{
    if (e.key!=='ArrowUp' && e.key!=='ArrowDown') return;
    e.preventDefault();
    control(e.key==='ArrowUp'?1:-1);
  };
  if (signal?.aborted) return null;
  signal?.addEventListener('abort',cancel,{once:true});
  window.addEventListener('keydown',arrows);
  let rect;
  try { rect=await run(tab,regionPicker,[key]); }
  finally {
    signal?.removeEventListener('abort',cancel);
    window.removeEventListener('keydown',arrows);
  }
  if (!rect || signal?.aborted) return null;
  const png=await chrome.tabs.captureVisibleTab(tab.windowId,{format:'png'});
  const active=await current();
  if (active.id!==tab.id || active.url!==tab.url) throw Error('网页已切换，截图已丢弃。');
  const image=new Image();
  image.src=png;
  await image.decode();
  if (signal?.aborted) return null;
  const sx=image.naturalWidth/rect.vw, sy=image.naturalHeight/rect.vh;
  const data=imageData(image,rect.left*sx,rect.top*sy,rect.width*sx,rect.height*sy);
  return {type:'shot',kind:rect.element?'element':'region',image:data,title:tab.title,url:tab.url};
}
