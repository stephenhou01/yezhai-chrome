export const LIMIT = 16000;
const noAccess = '请在普通网页上点一下工具栏的页摘图标，授权读取当前页。';

async function current() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!/^https?:\/\//.test(tab?.url)) throw Error(noAccess);
  return tab;
}

async function run(tab, func) {
  let results;
  try {
    results = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func, args: [LIMIT] });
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

function regionPicker() {
  return new Promise(resolve => {
    const host = document.createElement('div');
    host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;';
    const root = host.attachShadow({ mode: 'closed' });
    const layer = document.createElement('div');
    layer.style.cssText = 'position:fixed;inset:0;cursor:crosshair;touch-action:none;user-select:none;background:#10272b55;overflow:hidden';
    const tip = document.createElement('div');
    tip.textContent = '拖动框选提问区域 · Esc 取消';
    tip.style.cssText = 'position:absolute;top:18px;left:50%;transform:translateX(-50%);background:#124741;color:#fff;font:14px/36px system-ui;padding:0 16px;border-radius:8px;white-space:nowrap;pointer-events:none';
    const box = document.createElement('div');
    box.style.cssText = 'display:none;position:absolute;outline:2px solid #36e6bf;box-shadow:0 0 0 200vmax #10272b66;pointer-events:none';
    layer.append(tip, box);
    root.append(layer);
    document.documentElement.append(host);
    const events = new AbortController();
    const listen = (name, fn) => window.addEventListener(name, fn, { capture:true, signal:events.signal, passive:false });
    const timer = setTimeout(() => finish(null), 60000);
    function finish(rect) {
      clearTimeout(timer);
      events.abort();
      host.remove();
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(rect)));
    }
    let start;
    function measure(e) {
      const x = Math.min(innerWidth, Math.max(0, e.clientX));
      const y = Math.min(innerHeight, Math.max(0, e.clientY));
      return { left:Math.min(start.x,x), top:Math.min(start.y,y), width:Math.abs(x-start.x), height:Math.abs(y-start.y), vw:innerWidth, vh:innerHeight };
    }
    listen('keydown', e => { e.preventDefault(); e.stopImmediatePropagation(); if (e.key === 'Escape') finish(null); });
    listen('wheel', e => e.preventDefault());
    listen('resize', () => finish(null));
    listen('pointercancel', () => finish(null));
    listen('pointerdown', e => {
      if (!e.isTrusted || e.target !== host) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.button !== 0) return finish(null);
      start = { x:e.clientX, y:e.clientY };
      layer.setPointerCapture(e.pointerId);
      tip.remove(); layer.style.background = 'transparent';
    });
    listen('pointermove', e => {
      if (!start) return;
      const r = measure(e);
      Object.assign(box.style, { display:'block', left:`${r.left}px`, top:`${r.top}px`, width:`${r.width}px`, height:`${r.height}px` });
    });
    listen('pointerup', e => {
      if (!start || !e.isTrusted) return;
      e.stopImmediatePropagation(); e.preventDefault();
      const r = measure(e);
      finish(r.width >= 6 && r.height >= 6 ? r : null);
    });
  });
}

export async function getShot() {
  const tab = await current();
  const rect = await run(tab, regionPicker);
  if (!rect) return null;
  const png = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  const active = await current();
  if (active.id !== tab.id || active.url !== tab.url) throw Error('网页已切换，截图已丢弃。');
  const image = new Image();
  image.src = png;
  await image.decode();
  const sx = image.width / rect.vw, sy = image.height / rect.vh;
  const width = rect.width * sx, height = rect.height * sy;
  const scale = Math.min(1, 2048 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  canvas.getContext('2d').drawImage(image, rect.left*sx, rect.top*sy, width, height, 0, 0, canvas.width, canvas.height);
  return { type:'shot', image:canvas.toDataURL('image/jpeg', .93), title:tab.title, url:tab.url };
}
