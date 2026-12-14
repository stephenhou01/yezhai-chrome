(() => {
  if (globalThis.pageClipActive) return;
  globalThis.pageClipActive = true;
  const host = document.createElement('div');
  const shadow = host.attachShadow({ mode: 'closed' });
  const ask = document.createElement('button');
  ask.textContent = '问页摘';
  ask.style.cssText = 'all:initial;display:block;font:500 13px/32px system-ui,sans-serif;cursor:pointer;border-radius:7px;background:#11685f;color:white;padding:0 13px;box-shadow:0 3px 14px #132e3530;white-space:nowrap';
  shadow.append(ask);
  let quote;
  const hide = () => host.remove();
  document.addEventListener('pointerdown', e => { if (e.target !== host) hide(); }, true);
  document.addEventListener('keydown', hide, true);
  document.addEventListener('scroll', hide, true);
  window.addEventListener('pagehide', hide);
  document.addEventListener('pointerup', event => {
    if (!event.isTrusted || event.button !== 0 || event.target === host || !(event.target instanceof Element)) return;
    if (event.target.closest('input, textarea, [contenteditable]')) return;
    const selection = getSelection();
    quote = selection?.toString().trim();
    if (!quote || selection.isCollapsed || !selection.rangeCount || !chrome.runtime?.id) return;
    const x = Math.max(6, Math.min(innerWidth - 80, event.clientX - 32));
    const y = event.clientY + 48 < innerHeight ? event.clientY + 10 : event.clientY - 44;
    host.style.cssText = `all:initial!important;position:fixed!important;top:${y}px!important;left:${x}px!important;z-index:2147483647!important;`;
    document.documentElement.append(host);
  }, true);
  ask.onpointerdown = e => e.preventDefault();
  ask.onclick = e => {
    hide();
    if (e.isTrusted && chrome.runtime?.id) chrome.runtime.sendMessage({ type: 'quote', text: quote });
  };
})();
