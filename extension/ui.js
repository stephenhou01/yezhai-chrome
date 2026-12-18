export const $ = id => document.getElementById(id);
export const all = selector => document.querySelectorAll(selector);
export function element(tag, text, cls) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}

const paths = {
  bell:'M18 9a6 6 0 0 0-12 0c0 4-1 6-3 8h18c-2-2-3-4-3-8M10 20a2.2 2.2 0 0 0 4 0M12 2v1',
  folder:'M3 5h7l2 3h9v11H3z', more:'M5 12h.2m6.7 0h.2m6.7 0h.2',
  list:'M4 5h1m4 0h11M4 12h1m4 0h11M4 19h1m4 0h11',
  gallery:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  sidebar:'M3 4h18v16H3ZM10 4v16M6 8h1M6 12h1',
  write:'M12 4H4v16h16v-8M10 14l1-4 9-9 3 3-9 9z',
  pin:'M8 3h8M9 3v7l-4 5h14l-4-5V3M12 15v7',
  trash:'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  lock:'M7 10V7a5 5 0 0 1 10 0v3M12 14v3M6 10H18Q20 10 20 12V19Q20 21 18 21H6Q4 21 4 19V12Q4 10 6 10Z',
  unlock:'M7 10V7a5 5 0 0 1 10 0M12 14v3M6 10H18Q20 10 20 12V19Q20 21 18 21H6Q4 21 4 19V12Q4 10 6 10Z',
  settings:'m9 4 1-2h4l1 2 2 1 2-.2 2 3.4-1.3 2v3.6l1.3 2-2 3.4-2-.2-2 1-1 2h-4l-1-2-2-1-2 .2-2-3.4 1.3-2v-3.6L3 8.2l2-3.4L7 5z M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0',
  quote:'M4 9V5h16v4M12 5v15m-4 0h8',
  shot:'M3 8V4h5m8 0h5v4m0 8v4h-5m-8 0H3v-4M7 8H17V16H7Z',
  page:'m9 15 6-6M8 9l-4 4a5 5 0 1 0 7 7l4-4M16 15l4-4a5 5 0 1 0-7-7L9 8',
  send:'M12 20V4M5 11l7-7 7 7', stop:'M6 6H18V18H6Z', close:'M6 6l12 12M6 18 18 6',
  save:'M6 3h12a1 1 0 0 1 1 1v17l-7-5-7 5V4a1 1 0 0 1 1-1Z',
  copy:'M9 8H20V21H8V9ZM15 5V3H3V15H5', plus:'M12 5v14M5 12h14',
  sync:'M3 11a9 9 0 0 1 16-4l2 2M21 4v5h-5M21 13a9 9 0 0 1-16 4l-2-2M3 20v-5h5'
};
export function decorate(button, icon, title) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  const p = document.createElementNS(svg.namespaceURI,'path');
  for (const [key, value] of Object.entries({viewBox:'0 0 24 24', fill:'none', stroke:'currentColor', 'stroke-linecap':'round', 'stroke-linejoin':'round', 'stroke-width':'1.8', 'aria-hidden':'true'})) svg.setAttribute(key,value);
  p.setAttribute('d',paths[icon]);
  svg.append(p);
  button.querySelector('svg')?.remove();
  button.prepend(svg);
  if (title) {
    button.title = title;
    button.setAttribute('aria-label',title);
  }
}
for (const button of all('[data-icon]')) decorate(button, button.dataset.icon);
for (const button of all('[data-close]')) button.onclick = () => button.closest('dialog').close();

let toastTimer;
export function toast(message) {
  clearTimeout(toastTimer);
  $('toast').textContent = message;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => $('toast').hidden = true, 3000);
}
export function warn(message) {
  $('noticeText').textContent = message;
  $('notice').showModal();
}
export function handle(error) {
  if (error.name === 'AbortError') return;
  warn(error.message || '操作未完成，请重试。');
}
export async function copy(text, button) {
  try {
    await navigator.clipboard.writeText(text);
    if (!button) return toast('已复制');
    const original = button.textContent;
    button.textContent = '已复制';
    button.disabled = true;
    setTimeout(() => { button.disabled = false; button.textContent = original; }, 1700);
  } catch { warn('剪贴板不可用，请选中文字后手动复制。'); }
}
export function action(text, icon, callback) {
  const button = element('button',text);
  if (icon) decorate(button,icon);
  button.onclick = callback;
  return button;
}

export function highlight(node,text,pattern){
  if(!pattern){node.append(text);return node}
  let offset=0;
  let start=-1;
  for(const match of text.matchAll(new RegExp(pattern.source,'giu'))){
    if(start<0 || match.index!==offset){
      if(start>=0)node.append(element('mark',text.slice(start,offset)));
      if(match.index>offset)node.append(text.slice(offset,match.index));
      start=match.index;
    }
    offset=match.index+match[0].length;
  }
  if(start>=0)node.append(element('mark',text.slice(start,offset)));
  node.append(text.slice(offset));
  return node;
}
