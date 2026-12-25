(()=>{
  if(globalThis.pageClipActive)return;
  globalThis.pageClipActive=true;
  const host=document.createElement('div'),shadow=host.attachShadow({mode:'closed'});
  const bar=document.createElement('div');
  host.style.cssText='all:initial!important;position:fixed!important;z-index:2147483647!important;top:0!important;left:0!important;width:max-content!important';
  bar.style.cssText='display:flex;align-items:center;flex-wrap:wrap;gap:3px;max-width:min(440px,calc(100vw - 22px));max-height:32vh;overflow:auto;padding:4px;background:#fff;border:1px solid #d6e0e1;border-radius:11px;box-shadow:0 4px 24px #132e352a';
  bar.setAttribute('role','group');
  bar.setAttribute('aria-label','页摘划词指令');
  shadow.append(bar);
  let items,loading,timer,revision=0,anchor;
  const hide=()=>{revision++;clearTimeout(timer);host.remove()};
  const siteKey='selectionBlock:'+location.hostname;
  const keys=['selectionEnabled','selectionMin','selectionWords',siteKey];
  let prefs,words=[];
  function configure(data){
    prefs=data;
    words=(data.selectionWords||'').toLowerCase().split(/[,，\n]/).map(s=>s.trim()).filter(Boolean);
  }
  chrome.storage.local.get(keys).then(data=>{if(!prefs)configure(data)});
  chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
    if(msg?.type==='selectionHost'&&sender.id===chrome.runtime.id)reply(location.hostname);
  });
  function allowed(){
    return prefs&&prefs.selectionEnabled!==false&&prefs[siteKey]!=='always'&&!(prefs[siteKey]>Date.now());
  }
  function matches(s){
    const text=s?.toString().trim();
    if(!text)return false;
    if(prefs.selectionMin>1&&Array.from(text.slice(0,prefs.selectionMin*2)).length<prefs.selectionMin)return false;
    if(!words.length)return true;
    const lower=text.toLowerCase();
    return words.some(word=>lower.includes(word));
  }
  const editable=node=>{
    const el=node?.nodeType===1?node:node?.parentElement;
    return el?.isContentEditable||el?.closest('input,textarea,select,[role="textbox"]');
  };
  function selected(){
    if(!chrome.runtime?.id)return;
    const s=getSelection();
    if(!s?.rangeCount||s.isCollapsed)return;
    const range=s.getRangeAt(0);
    // A paragraph selection can end at offset zero of the next editable block.
    if(!editable(range.startContainer)&&(!range.endOffset||!editable(range.endContainer)))return s;
  }
  // Load just the action names and bindings, without sending any selection to the worker.
  function actions(){
    return loading??=chrome.runtime.sendMessage({type:'actions'}).then(list=>{
      items=list||[];
      return items;
    }).catch(()=>{loading=null});
  }
  chrome.storage.onChanged.addListener((changes,area)=>{
    if(area==='local'&&keys.some(k=>changes[k])){
      hide();
      if(prefs){
        for(const k of keys)if(changes[k])prefs[k]=changes[k].newValue;
        configure(prefs);
      }else chrome.storage.local.get(keys).then(configure);
    }
    if(area==='local'&&changes.quickCommands){
      hide();items=loading=null;
      if(allowed()&&matches(selected()))actions();
    }
  });
  function invoke(commandId){
    const text=selected()?.toString().trim();
    hide();
    if(text)chrome.runtime.sendMessage({type:'quote',text:text.slice(0,16000),title:document.title,commandId}).catch(()=>{});
  }
  function place(){
    const {width,height}=bar.getBoundingClientRect(),{left,top,bottom}=anchor;
    const x=Math.max(5,Math.min(innerWidth-width-5,left-width/2));
    const y=bottom+height+14<=innerHeight?bottom+8:Math.max(5,top-height-8);
    host.style.setProperty('left',x+'px','important');
    host.style.setProperty('top',y+'px','important');
  }
  async function bookmark(button){
    const text=selected()?.toString().trim(),seq=++revision;
    if(!text)return hide();
    button.disabled=true;
    button.textContent='收藏中…';
    const result=text.length>320000?{error:'选文太长，请分段收藏'}:
      await chrome.runtime.sendMessage({type:'bookmark',text,title:document.title}).catch(()=>null);
    if(seq!==revision||!host.isConnected)return;
    const status=document.createElement('span');
    status.setAttribute('role','status');
    status.style.cssText='padding:0 10px;font:500 13px/30px system-ui,sans-serif;color:'+(result?.id&&!result.size?.over?'#11685f':'#a33729');
    status.textContent=result?.id?((result.duplicate?'已收藏过':'已收藏')+' · '+result.size.label):(result?.error||'请刷新网页后重试');
    bar.replaceChildren(status);
    if(result?.id){
      button.disabled=false;
      button.textContent='查看收藏';
      button.onclick=e=>{
        if(!e.isTrusted)return;
        chrome.runtime.sendMessage({type:'viewBookmark',id:result.id}).catch(()=>{});
        hide();
      };
      bar.append(button);
    }
    place();
    timer=setTimeout(hide,3500);
  }
  function draw(list){
    bar.replaceChildren();
    for(const item of [...list.slice(0,3),{name:'收藏',bookmark:true},{name:'设置',settings:true}]){
      const b=document.createElement('button');
      b.type='button';
      b.textContent=item.name;
      b.style.cssText='all:initial;cursor:pointer;border-radius:7px;font:500 13px/30px system-ui,sans-serif;padding:0 10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;box-sizing:border-box;user-select:none;color:#11685f;background:#e5f3ef';
      if(item.settings){
        b.title='划词设置与站点屏蔽';
        b.style.background='#f2f5f5';
      }else if(item.bookmark){
        b.style.background='#11685f';
        b.style.color='white';
        b.title='收藏选中文字和网页地址';
        const text=selected()?.toString().trim()||'';
        if(text.length>1000){
          let count=0;
          for(const {segment} of new Intl.Segmenter('zh',{granularity:'grapheme'}).segment(text)){
            if(segment.trim()&&++count>1000){
              b.textContent='收藏 · 超过 1000 字';
              b.style.background='#a33729';
              break;
            }
          }
        }
      }else if(item.key)b.title='Alt / ⌥ + '+item.key;
      b.onmouseenter=()=>b.style.filter='brightness(.94)';
      b.onmouseleave=()=>b.style.filter='';
      b.onpointerdown=b.onmousedown=e=>e.preventDefault();
      b.onclick=e=>{
        if(!e.isTrusted)return;
        if(item.settings){
          hide();
          chrome.runtime.sendMessage({type:'selectionSettings'}).catch(()=>{});
        }else if(item.bookmark)bookmark(b);
        else invoke(item.id);
      };
      bar.append(b);
    }
  }
  async function show(e){
    if(!allowed()||!e.isTrusted||e.target===host||editable(e.target))return;
    hide();
    const seq=revision,s=selected();
    if(!matches(s))return;
    const range=s.getRangeAt(0),rects=Array.from(range.getClientRects()).filter(r=>r.bottom>=0&&r.top<=innerHeight&&r.width>0);
    const rect=rects[s.focusNode===range.startContainer&&s.focusOffset===range.startOffset?0:rects.length-1];
    if(!rect)return;
    anchor={left:e.clientX??(rect.left+rect.width/2),top:rect.top,bottom:rect.bottom};
    const list=items||await actions();
    if(!list||seq!==revision||!selected())return;
    draw(list);
    document.documentElement.append(host);
    place();
  }
  document.addEventListener('pointerdown',e=>{if(e.target!==host)hide()},true);
  document.addEventListener('pointerup',e=>{if(e.button===0)show(e)},true);
  document.addEventListener('keyup',e=>{
    if((e.shiftKey&&/^(Arrow|Home|End|Page)/.test(e.key))||((e.ctrlKey||e.metaKey)&&e.code==='KeyA'))show(e);
  },true);
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape')hide();
    if(!allowed()||!e.isTrusted||e.repeat||e.isComposing||!e.altKey||e.metaKey||e.ctrlKey||e.shiftKey||
      editable(e.target)||!matches(selected()))return;
    if(!/^Digit[1-9]$/.test(e.code))return;
    const key=e.code.slice(-1);
    if(!items){
      const seq=revision;
      actions().then(list=>{
        const item=list?.find(i=>i.key===key);
        if(item&&revision===seq)invoke(item.id);
      });
      return;
    }
    const action=items.find(i=>i.key===key);
    if(action){e.preventDefault();e.stopPropagation();invoke(action.id)}
  },true);
  document.addEventListener('selectionchange',()=>{if(host.isConnected&&!selected())hide()});
  document.addEventListener('scroll',hide,true);
  window.addEventListener('resize',hide);
  window.addEventListener('pagehide',hide);
})();
