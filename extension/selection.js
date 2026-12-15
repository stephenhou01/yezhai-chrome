(()=>{
  if(globalThis.pageClipActive)return;
  globalThis.pageClipActive=true;
  const host=document.createElement('div'),shadow=host.attachShadow({mode:'closed'});
  const bar=document.createElement('div');
  bar.style.cssText='display:flex;flex-wrap:wrap;gap:2px;max-width:min(440px,94vw);max-height:32vh;overflow:auto;padding:4px;background:#fff;border:1px solid #d6e0e1;border-radius:11px;box-shadow:0 4px 24px #132e352a';
  shadow.append(bar);
  let items=[];
  const hide=()=>host.remove();
  function quote(){
    const selection=getSelection();
    if(!selection||selection.isCollapsed||!selection.rangeCount||!chrome.runtime?.id)return '';
    if(selection.anchorNode?.parentElement?.closest('input,textarea,[contenteditable]'))return '';
    return selection.toString().trim().slice(0,16000);
  }
  function invoke(commandId){
    const text=quote();hide();
    if(text)chrome.runtime.sendMessage({type:'quote',text,commandId}).catch(()=>{});
  }
  function draw(list){
    items=list;
    bar.replaceChildren();
    for(const item of [{name:'问页摘'},...items]){
      const b=document.createElement('button');
      b.textContent=item.name;
      b.style.cssText='all:initial;cursor:pointer;border-radius:7px;font:500 13px/30px system-ui,sans-serif;padding:0 10px;white-space:nowrap;color:#11685f;background:#e5f3ef';
      if(!item.id){b.style.background='#11685f';b.style.color='white'}
      if(item.key)b.title='Alt / ⌥ + '+item.key;
      b.onpointerdown=e=>e.preventDefault();
      b.onmousedown=e=>e.preventDefault();
      b.onclick=e=>{if(e.isTrusted)invoke(item.id)};
      bar.append(b);
    }
  }
  draw([]);
  chrome.runtime.sendMessage({type:'actions'}).then(list=>{if(list)draw(list)}).catch(()=>{});
  chrome.storage.onChanged.addListener((changes,area)=>{
    if(area==='local'&&changes.quickCommands)draw(changes.quickCommands.newValue.items);
  });
  document.addEventListener('pointerdown',e=>{if(e.target!==host)hide()},true);
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape')hide();
    if(!e.isTrusted||e.repeat||e.isComposing||!e.altKey||e.metaKey||e.ctrlKey||e.shiftKey||
      e.target.closest?.('input,textarea,[contenteditable]')||!quote())return;
    const action=items.find(i=>i.key&&e.code==='Digit'+i.key);
    if(action){e.preventDefault();e.stopPropagation();invoke(action.id)}
  },true);
  document.addEventListener('scroll',hide,true);
  window.addEventListener('pagehide',hide);
  document.addEventListener('pointerup',e=>{
    if(!e.isTrusted||e.button!==0||e.target===host||e.target.closest?.('input,textarea,[contenteditable]')||!quote())return;
    host.style.cssText='all:initial!important;position:fixed!important;z-index:2147483647!important;top:0!important;left:0!important';
    document.documentElement.append(host);
    const {width,height}=bar.getBoundingClientRect();
    host.style.setProperty('left',Math.max(4,Math.min(innerWidth-width-5,e.clientX-32))+'px','important');
    host.style.setProperty('top',Math.max(4,e.clientY+height+12<innerHeight?e.clientY+10:e.clientY-height-9)+'px','important');
  },true);
})();
